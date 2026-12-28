import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export class PathJailError extends Error {
  readonly status: 400 | 403;

  constructor(message: string, status: 400 | 403 = 400) {
    super(message);
    this.name = "PathJailError";
    this.status = status;
  }
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function validateRawRelativePath(rawPath: string, allowEmpty: boolean): string {
  if (rawPath.includes("\0")) {
    throw new PathJailError("Null bytes are not allowed in paths.", 400);
  }

  // Decode once if someone passed encoded traversal inside an already-parsed param
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    throw new PathJailError("Malformed percent-encoding in path.", 400);
  }

  for (const candidate of [rawPath, decoded]) {
    if (candidate.includes("\0")) {
      throw new PathJailError("Null bytes are not allowed in paths.", 400);
    }
    if (candidate.includes("\\")) {
      throw new PathJailError("Backslashes are not allowed in paths.", 400);
    }
    if (isAbsolute(candidate) || candidate.startsWith("/")) {
      throw new PathJailError("Absolute paths are not allowed.", 403);
    }
    const segments = candidate.split("/");
    if (segments.some((seg) => seg === "..")) {
      throw new PathJailError("Path traversal ('..') is forbidden.", 403);
    }
  }

  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === ".") {
    if (allowEmpty) return "";
    throw new PathJailError("A relative file path is required.", 400);
  }

  return trimmed;
}

/**
 * Resolves a user-supplied relative path strictly inside projectRoot.
 * Checks canonical realpath of the target (or deepest existing ancestor when writing new files)
 * so symlink escapes are rejected with 403.
 */
export async function resolveInProjectJail(
  projectRoot: string,
  rawRelativePath: string,
  options: { allowEmpty?: boolean; mustExist?: boolean } = {}
): Promise<{ absPath: string; relPath: string; projectRealRoot: string }> {
  const allowEmpty = options.allowEmpty ?? false;
  const mustExist = options.mustExist ?? true;

  const cleaned = validateRawRelativePath(rawRelativePath, allowEmpty);
  const projectRealRoot = await realpath(projectRoot);
  const candidate = resolve(projectRealRoot, cleaned || ".");

  if (!isInsideRoot(projectRealRoot, candidate)) {
    throw new PathJailError("Resolved path escapes project root.", 403);
  }

  if (mustExist) {
    let targetReal: string;
    try {
      targetReal = await realpath(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        // Re-throw ENOENT directly so route returns 404
        throw err;
      }
      throw new PathJailError("Unable to resolve path safely.", 403);
    }
    if (!isInsideRoot(projectRealRoot, targetReal)) {
      throw new PathJailError("Symlink target escapes project root.", 403);
    }
    const relPath = relative(projectRealRoot, targetReal).split(sep).join("/");
    return { absPath: targetReal, relPath, projectRealRoot };
  }

  // Write mode: target may not exist yet, verify target isn't an escaping symlink and deepest existing parent is inside jail
  try {
    const stat = await lstat(candidate);
    if (stat.isSymbolicLink()) {
      const targetReal = await realpath(candidate);
      if (!isInsideRoot(projectRealRoot, targetReal)) {
        throw new PathJailError("Symlink target escapes project root.", 403);
      }
      return {
        absPath: targetReal,
        relPath: relative(projectRealRoot, targetReal).split(sep).join("/"),
        projectRealRoot,
      };
    }
  } catch (err) {
    if (err instanceof PathJailError) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") {
      throw new PathJailError("Unable to inspect destination path.", 403);
    }
  }

  let ancestor = dirname(candidate);
  while (true) {
    try {
      const ancestorReal = await realpath(ancestor);
      if (!isInsideRoot(projectRealRoot, ancestorReal)) {
        throw new PathJailError("Parent directory escapes project root.", 403);
      }
      break;
    } catch (err) {
      if (err instanceof PathJailError) throw err;
      const parent = dirname(ancestor);
      if (parent === ancestor) {
        throw new PathJailError("Unable to verify parent directory.", 403);
      }
      ancestor = parent;
    }
  }

  const relPath = relative(projectRealRoot, candidate).split(sep).join("/");
  return { absPath: candidate, relPath, projectRealRoot };
}

export function isProtectedGitPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return normalized === ".git" || normalized.startsWith(".git/") || normalized.split("/").includes(".git");
}

export function assertNotProtectedPath(relPath: string, actionLabel = "modify"): void {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized === ".") {
    throw new PathJailError(`Cannot ${actionLabel} project root.`, 403);
  }
  if (isProtectedGitPath(normalized)) {
    throw new PathJailError(`Cannot ${actionLabel} protected .git path.`, 403);
  }
}

/**
 * Resolves a relative path inside projectRoot WITHOUT following the leaf symlink itself.
 * Every existing parent directory component is verified via realpath to remain inside projectRoot.
 * Ideal for rename and delete operations so symlinks are never dereferenced outside the jail.
 */
export async function resolveNoFollowInProjectJail(
  projectRoot: string,
  rawRelativePath: string,
  options: { allowEmpty?: boolean; mustExist?: boolean } = {}
): Promise<{ absPath: string; relPath: string; projectRealRoot: string; isSymlink: boolean }> {
  const allowEmpty = options.allowEmpty ?? false;
  const mustExist = options.mustExist ?? true;

  const cleaned = validateRawRelativePath(rawRelativePath, allowEmpty);
  const projectRealRoot = await realpath(projectRoot);
  const candidate = resolve(projectRealRoot, cleaned || ".");

  if (!isInsideRoot(projectRealRoot, candidate)) {
    throw new PathJailError("Resolved path escapes project root.", 403);
  }

  let isSymlink = false;
  if (candidate !== projectRealRoot) {
    // Walk ancestors up to projectRealRoot ensuring no parent dir is an escaping symlink
    let ancestor = dirname(candidate);
    while (true) {
      try {
        const ancestorReal = await realpath(ancestor);
        if (!isInsideRoot(projectRealRoot, ancestorReal)) {
          throw new PathJailError("Parent directory escapes project root.", 403);
        }
        break;
      } catch (err) {
        if (err instanceof PathJailError) throw err;
        const parent = dirname(ancestor);
        if (parent === ancestor) {
          throw new PathJailError("Unable to verify parent directory.", 403);
        }
        ancestor = parent;
      }
    }

    try {
      const stat = await lstat(candidate);
      isSymlink = stat.isSymbolicLink();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        if (mustExist) throw err;
      } else {
        throw new PathJailError("Unable to inspect target path.", 403);
      }
    }
  }

  const relPath = relative(projectRealRoot, candidate).split(sep).join("/");
  return { absPath: candidate, relPath, projectRealRoot, isSymlink };
}

/**
 * Ensures a project directory itself is directly inside PROJECTS_ROOT and not an escaping symlink.
 */
export async function resolveProjectDir(projectsRoot: string, dirPath: string): Promise<string> {
  const realRoot = await realpath(projectsRoot);
  const realDir = await realpath(dirPath);
  if (!isInsideRoot(realRoot, realDir) || realDir === realRoot) {
    throw new PathJailError("Project path escapes projects root.", 403);
  }
  return realDir;
}
