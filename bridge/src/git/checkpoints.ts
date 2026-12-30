import { lstat, mkdir, readdir, rmdir, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { EventStore } from "../db/store.ts";
import { resolveProjectDir } from "../fs/jail.ts";
import {
  ProjectNameSchema,
  type CheckpointPreviewFile,
  type CheckpointPreviewResponse,
  type CheckpointRecord,
  type SessionRewoundPayload,
} from "../types.ts";

const EXCLUDED_DIRS = ["node_modules/", ".git/", ".next/", "dist/", "build/", ".venv/"];
const EXCLUDED_SEGMENTS = new Set(["node_modules", ".git", ".next", "dist", "build", ".venv"]);

const CHECKPOINT_AUTHOR_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: "Antigravity Checkpoints",
  GIT_AUTHOR_EMAIL: "checkpoints@local",
  GIT_COMMITTER_NAME: "Antigravity Checkpoints",
  GIT_COMMITTER_EMAIL: "checkpoints@local",
  GIT_TERMINAL_PROMPT: "0",
};

interface GitRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function runGit(args: string[], options: { cwd: string; env?: Record<string, string>; stdinText?: string }): Promise<GitRunResult> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: options.cwd,
    env: {
      ...process.env,
      ...CHECKPOINT_AUTHOR_ENV,
      ...options.env,
    },
    stdin: options.stdinText !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (options.stdinText !== undefined && proc.stdin && typeof proc.stdin !== "number") {
    proc.stdin.write(options.stdinText);
    proc.stdin.end();
  }

  const [stdout, stderr, exitCode] = await Promise.all([
    proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(""),
    proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(""),
    proc.exited,
  ]);

  return { exitCode, stdout, stderr };
}

function isExcludedPath(relPath: string): boolean {
  const segments = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
  return segments.some((seg) => EXCLUDED_SEGMENTS.has(seg));
}

function isSafeRelativeWorktreePath(relPath: string): boolean {
  if (!relPath || relPath.includes("\0") || relPath.includes("\\")) return false;
  if (isAbsolute(relPath) || relPath.startsWith("/")) return false;
  const segments = relPath.split("/");
  if (segments.some((s) => s === "..")) return false;
  if (isExcludedPath(relPath)) return false;
  return true;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function hasSymlinkParentInsideRoot(projectRealRoot: string, relPath: string): Promise<boolean> {
  const segments = relPath.split("/").filter(Boolean);
  let cursor = projectRealRoot;
  for (let i = 0; i < segments.length - 1; i++) {
    cursor = join(cursor, segments[i]!);
    try {
      const info = await lstat(cursor);
      if (info.isSymbolicLink()) return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return false;
      return true;
    }
  }
  return false;
}

function parseDiffTreeNameStatusZ(raw: string): CheckpointPreviewFile[] {
  const parts = raw.split("\0");
  const files: CheckpointPreviewFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i];
    if (!status) continue;
    const code = status[0];
    if (code === "R" || code === "C") {
      const oldPath = parts[i + 1] ?? "";
      const newPath = parts[i + 2] ?? "";
      i += 2;
      if (oldPath && isSafeRelativeWorktreePath(oldPath)) {
        files.push({ path: oldPath, action: "restore" });
      }
      if (newPath && isSafeRelativeWorktreePath(newPath)) {
        files.push({ path: newPath, action: "delete" });
      }
      continue;
    }
    const filePath = parts[i + 1] ?? "";
    i += 1;
    if (!filePath || !isSafeRelativeWorktreePath(filePath)) continue;

    // diff-tree runs from <checkpoint> -> <current>, so invert semantics for rewind:
    // A (added since checkpoint)   => delete on rewind
    // D (deleted since checkpoint) => restore on rewind
    // M/T (modified)               => modify (revert) on rewind
    if (code === "A") {
      files.push({ path: filePath, action: "delete" });
    } else if (code === "D") {
      files.push({ path: filePath, action: "restore" });
    } else {
      files.push({ path: filePath, action: "modify" });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function pruneEmptyParents(projectRealRoot: string, fileAbsPath: string): Promise<void> {
  let current = dirname(fileAbsPath);
  while (current !== projectRealRoot && isInsideRoot(projectRealRoot, current)) {
    const rel = relative(projectRealRoot, current).split(sep).join("/");
    if (isExcludedPath(rel)) break;
    try {
      const entries = await readdir(current);
      if (entries.length > 0) break;
      await rmdir(current);
      current = dirname(current);
    } catch {
      break;
    }
  }
}

export class ShadowCheckpointManager {
  constructor(
    private readonly projectsRoot: string,
    private readonly checkpointsDir: string,
    private readonly store: EventStore
  ) {}

  private getShadowRepoPath(projectName: string): string {
    const parsed = ProjectNameSchema.safeParse(projectName);
    if (!parsed.success) {
      throw new Error(`Invalid project name for checkpoint repository: ${projectName}`);
    }
    const baseRoot = resolve(this.checkpointsDir);
    const repoPath = resolve(baseRoot, `${parsed.data}.git`);
    if (!isInsideRoot(baseRoot, repoPath) || repoPath === baseRoot) {
      throw new Error("Shadow checkpoint repository path escaped checkpoints root.");
    }
    return repoPath;
  }

  private async ensureShadowRepo(projectName: string): Promise<string> {
    await mkdir(this.checkpointsDir, { recursive: true });
    const shadowRepo = this.getShadowRepoPath(projectName);

    let exists = false;
    try {
      const info = await lstat(join(shadowRepo, "HEAD"));
      exists = info.isFile();
    } catch {
      exists = false;
    }

    if (!exists) {
      await mkdir(shadowRepo, { recursive: true });
      const initRes = await runGit(["init", "--bare", shadowRepo], {
        cwd: this.checkpointsDir,
      });
      if (initRes.exitCode !== 0) {
        throw new Error(`Failed to initialize shadow git repo: ${initRes.stderr.trim()}`);
      }
    }

    // Always enforce safe exclude rules so shadow snapshots stay tiny and never touch .git or build dirs
    const infoDir = join(shadowRepo, "info");
    await mkdir(infoDir, { recursive: true });
    await writeFile(join(infoDir, "exclude"), `${EXCLUDED_DIRS.join("\n")}\n`, "utf8");

    return shadowRepo;
  }

  private async writeWorktreeTree(shadowRepo: string, projectRealRoot: string): Promise<string> {
    const tmpIndex = join(shadowRepo, `tmp-index-${crypto.randomUUID()}`);
    const env = {
      GIT_DIR: shadowRepo,
      GIT_WORK_TREE: projectRealRoot,
      GIT_INDEX_FILE: tmpIndex,
    };

    try {
      // Excluded directories (node_modules/, .git/, .next/, dist/, build/, .venv/) are
      // written to <shadowRepo>/info/exclude right before this call, so plain `git add -A`
      // skips them cleanly without triggering Git's ignored-pathspec exit code 1.
      const addRes = await runGit(["add", "-A"], { cwd: projectRealRoot, env });
      if (addRes.exitCode !== 0) {
        throw new Error(`Shadow git add failed: ${addRes.stderr.trim()}`);
      }

      const treeRes = await runGit(["write-tree"], { cwd: projectRealRoot, env });
      if (treeRes.exitCode !== 0) {
        throw new Error(`Shadow git write-tree failed: ${treeRes.stderr.trim()}`);
      }
      const treeHash = treeRes.stdout.trim();
      if (!/^[0-9a-f]{40,64}$/i.test(treeHash)) {
        throw new Error(`Unexpected tree hash from shadow git: ${treeHash}`);
      }
      return treeHash;
    } finally {
      await unlink(tmpIndex).catch(() => undefined);
      await unlink(`${tmpIndex}.lock`).catch(() => undefined);
    }
  }

  async createCheckpoint(input: {
    sessionId: string;
    projectId: string;
    projectName: string;
    projectPath: string;
    promptPreview: string;
  }): Promise<CheckpointRecord> {
    const projectRealRoot = await resolveProjectDir(this.projectsRoot, input.projectPath);
    const shadowRepo = await this.ensureShadowRepo(input.projectName);
    const treeHash = await this.writeWorktreeTree(shadowRepo, projectRealRoot);

    const checkpointId = `cp_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
    const preview = input.promptPreview.replace(/\s+/g, " ").trim().slice(0, 140) || "Turn checkpoint";
    const env = {
      GIT_DIR: shadowRepo,
      GIT_WORK_TREE: projectRealRoot,
    };

    const commitRes = await runGit(
      ["commit-tree", treeHash, "-m", `checkpoint ${checkpointId}: ${preview}`],
      { cwd: projectRealRoot, env }
    );
    if (commitRes.exitCode !== 0) {
      throw new Error(`Shadow git commit-tree failed: ${commitRes.stderr.trim()}`);
    }
    const commitHash = commitRes.stdout.trim();
    if (!/^[0-9a-f]{40,64}$/i.test(commitHash)) {
      throw new Error(`Unexpected commit hash from shadow git: ${commitHash}`);
    }

    const refRes = await runGit(["update-ref", `refs/agy-checkpoints/${checkpointId}`, commitHash], {
      cwd: projectRealRoot,
      env,
    });
    if (refRes.exitCode !== 0) {
      throw new Error(`Shadow git update-ref failed: ${refRes.stderr.trim()}`);
    }

    const record: CheckpointRecord = {
      checkpointId,
      sessionId: input.sessionId,
      project: input.projectName,
      projectId: input.projectId,
      commitHash,
      promptPreview: preview,
      createdAt: Date.now(),
    };

    return this.store.insertCheckpoint(record);
  }

  async deleteProjectRepo(projectName: string): Promise<boolean> {
    const repoPath = this.getShadowRepoPath(projectName);
    try {
      await lstat(repoPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return false;
      throw err;
    }
    await rm(repoPath, { recursive: true, force: true });
    return true;
  }

  listCheckpoints(sessionId: string): CheckpointRecord[] {
    return this.store.listCheckpointsBySession(sessionId);
  }

  private async verifyCheckpointAndDiff(sessionId: string, checkpointId: string): Promise<{
    checkpoint: CheckpointRecord;
    shadowRepo: string;
    projectRealRoot: string;
    files: CheckpointPreviewFile[];
  }> {
    const checkpoint = this.store.getCheckpoint(sessionId, checkpointId);
    if (!checkpoint) {
      throw new CheckpointNotFoundError("Checkpoint not found for this session.");
    }

    const project = this.store.getProjectById(checkpoint.projectId);
    if (!project) {
      throw new CheckpointNotFoundError("Project associated with checkpoint was not found.");
    }

    const projectRealRoot = await resolveProjectDir(this.projectsRoot, project.path);
    const shadowRepo = await this.ensureShadowRepo(checkpoint.project);
    const env = {
      GIT_DIR: shadowRepo,
      GIT_WORK_TREE: projectRealRoot,
    };

    const verifyRes = await runGit(["cat-file", "-t", checkpoint.commitHash], {
      cwd: projectRealRoot,
      env,
    });
    if (verifyRes.exitCode !== 0 || verifyRes.stdout.trim() !== "commit") {
      throw new CheckpointNotFoundError("Checkpoint snapshot object is missing from shadow repository.");
    }

    const currentTreeHash = await this.writeWorktreeTree(shadowRepo, projectRealRoot);
    const diffRes = await runGit(
      ["diff-tree", "--no-renames", "--name-status", "-r", "-z", checkpoint.commitHash, currentTreeHash],
      { cwd: projectRealRoot, env }
    );
    if (diffRes.exitCode !== 0) {
      throw new Error(`Shadow git diff-tree failed: ${diffRes.stderr.trim()}`);
    }

    const files = parseDiffTreeNameStatusZ(diffRes.stdout);
    return { checkpoint, shadowRepo, projectRealRoot, files };
  }

  async previewRewind(sessionId: string, checkpointId: string): Promise<CheckpointPreviewResponse> {
    const { checkpoint, files } = await this.verifyCheckpointAndDiff(sessionId, checkpointId);
    const summary = { modify: 0, restore: 0, delete: 0 };
    for (const f of files) {
      summary[f.action] += 1;
    }

    return {
      checkpointId: checkpoint.checkpointId,
      sessionId: checkpoint.sessionId,
      project: checkpoint.project,
      commitHash: checkpoint.commitHash,
      promptPreview: checkpoint.promptPreview,
      createdAt: checkpoint.createdAt,
      files,
      summary,
    };
  }

  async rewindToCheckpoint(sessionId: string, checkpointId: string): Promise<SessionRewoundPayload> {
    const { checkpoint, shadowRepo, projectRealRoot, files } = await this.verifyCheckpointAndDiff(
      sessionId,
      checkpointId
    );

    const modifiedFiles: string[] = [];
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const filesToCheckout: string[] = [];

    // 1. Delete files created after the checkpoint (strictly inside jail, never touching .git or excluded dirs)
    for (const f of files) {
      if (f.action !== "delete") {
        if (f.action === "modify") modifiedFiles.push(f.path);
        else restoredFiles.push(f.path);
        filesToCheckout.push(f.path);
        continue;
      }

      if (!isSafeRelativeWorktreePath(f.path)) continue;
      if (await hasSymlinkParentInsideRoot(projectRealRoot, f.path)) continue;

      const absTarget = resolve(projectRealRoot, f.path);
      if (!isInsideRoot(projectRealRoot, absTarget) || absTarget === projectRealRoot) continue;

      await rm(absTarget, { force: true });
      await pruneEmptyParents(projectRealRoot, absTarget);
      deletedFiles.push(f.path);
    }

    // 2. Restore modified and deleted files from the checkpoint commit via isolated temp index
    if (filesToCheckout.length > 0) {
      const safeToCheckout: string[] = [];
      for (const relPath of filesToCheckout) {
        if (!isSafeRelativeWorktreePath(relPath)) continue;
        if (await hasSymlinkParentInsideRoot(projectRealRoot, relPath)) continue;
        safeToCheckout.push(relPath);
      }

      if (safeToCheckout.length > 0) {
        const tmpIndex = join(shadowRepo, `tmp-restore-${crypto.randomUUID()}`);
        const env = {
          GIT_DIR: shadowRepo,
          GIT_WORK_TREE: projectRealRoot,
          GIT_INDEX_FILE: tmpIndex,
        };
        try {
          const readTreeRes = await runGit(["read-tree", checkpoint.commitHash], {
            cwd: projectRealRoot,
            env,
          });
          if (readTreeRes.exitCode !== 0) {
            throw new Error(`Shadow git read-tree failed: ${readTreeRes.stderr.trim()}`);
          }

          const checkoutRes = await runGit(["checkout-index", "-f", "--stdin", "-z"], {
            cwd: projectRealRoot,
            env,
            stdinText: `${safeToCheckout.join("\0")}\0`,
          });
          if (checkoutRes.exitCode !== 0) {
            throw new Error(`Shadow git checkout-index failed: ${checkoutRes.stderr.trim()}`);
          }
        } finally {
          await unlink(tmpIndex).catch(() => undefined);
          await unlink(`${tmpIndex}.lock`).catch(() => undefined);
        }
      }
    }

    return {
      checkpointId: checkpoint.checkpointId,
      sessionId: checkpoint.sessionId,
      project: checkpoint.project,
      commitHash: checkpoint.commitHash,
      promptPreview: checkpoint.promptPreview,
      modifiedFiles,
      restoredFiles,
      deletedFiles,
      rewoundAt: Date.now(),
    };
  }
}

export class CheckpointNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckpointNotFoundError";
  }
}
