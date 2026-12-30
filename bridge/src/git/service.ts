import { existsSync } from "node:fs";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactSensitive } from "../config.ts";
import { assertNotProtectedPath, resolveInProjectJail, resolveProjectDir } from "../fs/jail.ts";
import type { GitDiffResponse, GitFileStatus, GitStatusResponse } from "../types.ts";

const DEFAULT_PROJECT_GITIGNORE = `# Dependencies
node_modules/

# Environment & secrets
.env
.env.*
!.env.example
*.key
*.pem

# Build outputs
dist/
build/
.next/
.venv/

# OS & logs
.DS_Store
*.log
`;

const FALLBACK_AUTHOR_NAME = "Antigravity Mobile";
const FALLBACK_AUTHOR_EMAIL = "dev@antigravity.local";
const MAX_DIFF_BYTES = 512 * 1024;
const REMOTE_TIMEOUT_MS = 30_000;

export class GitServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "GitServiceError";
    this.code = code;
    this.status = status;
  }
}

export function isSensitiveFilePath(relPath: string): boolean {
  const base = relPath.split("/").pop() ?? relPath;
  const lower = base.toLowerCase();
  if (lower === ".env.example" || lower === ".env.sample" || lower === ".env.template") {
    return false;
  }
  return (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower.endsWith(".key") ||
    lower.endsWith(".pem") ||
    lower === "id_rsa" ||
    lower === "id_ed25519" ||
    lower === "id_ecdsa" ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx")
  );
}

interface GitCmdResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

async function runGitCmd(
  args: string[],
  cwd: string,
  options: { extraEnv?: Record<string, string>; timeoutMs?: number } = {}
): Promise<GitCmdResult> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
      ...options.extraEnv,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;
  let timer: Timer | undefined;
  if (options.timeoutMs) {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, options.timeoutMs);
  }

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(""),
      proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(""),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr, timedOut };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function truncateText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return { text, truncated: false };
  return {
    text: `${buf.subarray(0, maxBytes).toString("utf8")}\n... [truncated]`,
    truncated: true,
  };
}

function buildUntrackedUnifiedDiff(relPath: string, content: string): string {
  const lines = content.length === 0 ? [] : content.split("\n");
  const body = lines.map((line) => `+${line}`).join("\n");
  return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
}

export class JailedGitService {
  constructor(
    private readonly projectsRoot: string,
    private readonly maxFileBytes: number
  ) {}

  private async verifyRepoAtRoot(projectPath: string): Promise<{ projectRealRoot: string; initialized: boolean }> {
    const projectRealRoot = await resolveProjectDir(this.projectsRoot, projectPath);
    try {
      await lstat(join(projectRealRoot, ".git"));
    } catch {
      return { projectRealRoot, initialized: false };
    }

    const topRes = await runGitCmd(["rev-parse", "--show-toplevel"], projectRealRoot);
    if (topRes.exitCode !== 0) {
      return { projectRealRoot, initialized: false };
    }

    const reported = await realpath(topRes.stdout.trim()).catch(() => topRes.stdout.trim());
    if (reported !== projectRealRoot) {
      return { projectRealRoot, initialized: false };
    }

    return { projectRealRoot, initialized: true };
  }

  private async ensureInitialized(projectPath: string): Promise<string> {
    const { projectRealRoot, initialized } = await this.verifyRepoAtRoot(projectPath);
    if (!initialized) {
      throw new GitServiceError("GIT_NOT_INITIALIZED", "Git repository is not initialized in this project.", 400);
    }
    return projectRealRoot;
  }

  async getStatus(projectName: string, projectId: string, projectPath: string): Promise<GitStatusResponse> {
    const { projectRealRoot, initialized } = await this.verifyRepoAtRoot(projectPath);
    if (!initialized) {
      return {
        project: projectName,
        projectId,
        initialized: false,
        branch: null,
        detached: false,
        branches: [],
        staged: [],
        unstaged: [],
        untracked: [],
        ahead: 0,
        behind: 0,
        hasRemote: false,
        dirtyCount: 0,
      };
    }

    const [statusRes, branchesRes, remoteRes] = await Promise.all([
      runGitCmd(["status", "--porcelain=v2", "--branch", "-z"], projectRealRoot),
      runGitCmd(["for-each-ref", "--format=%(refname:short)", "refs/heads"], projectRealRoot),
      runGitCmd(["remote"], projectRealRoot),
    ]);

    if (statusRes.exitCode !== 0) {
      throw new GitServiceError("GIT_STATUS_FAILED", redactSensitive(statusRes.stderr.trim() || "git status failed"), 500);
    }

    let branch: string | null = null;
    let detached = false;
    let ahead = 0;
    let behind = 0;
    const staged: GitFileStatus[] = [];
    const unstaged: GitFileStatus[] = [];
    const untracked: GitFileStatus[] = [];
    const dirtySet = new Set<string>();

    const entries = statusRes.stdout.split("\0");
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) continue;

      if (entry.startsWith("# branch.head ")) {
        const val = entry.slice("# branch.head ".length).trim();
        if (val === "(detached)") {
          detached = true;
          branch = "HEAD";
        } else {
          branch = val;
        }
        continue;
      }

      if (entry.startsWith("# branch.ab ")) {
        const m = /\+(\d+)\s+-(\d+)/.exec(entry);
        if (m) {
          ahead = Number.parseInt(m[1]!, 10);
          behind = Number.parseInt(m[2]!, 10);
        }
        continue;
      }

      if (entry.startsWith("1 ")) {
        const parts = entry.split(" ");
        const xy = parts[1] ?? "..";
        const filePath = parts.slice(8).join(" ");
        if (!filePath) continue;
        dirtySet.add(filePath);
        const sensitive = isSensitiveFilePath(filePath);
        if (xy[0] && xy[0] !== ".") staged.push({ path: filePath, status: xy[0], sensitive });
        if (xy[1] && xy[1] !== ".") unstaged.push({ path: filePath, status: xy[1], sensitive });
        continue;
      }

      if (entry.startsWith("2 ")) {
        const parts = entry.split(" ");
        const xy = parts[1] ?? "..";
        const newPath = parts.slice(9).join(" ");
        const oldPath = entries[i + 1] ?? undefined;
        i += 1;
        if (!newPath) continue;
        dirtySet.add(newPath);
        const sensitive = isSensitiveFilePath(newPath);
        if (xy[0] && xy[0] !== ".") staged.push({ path: newPath, status: xy[0], oldPath, sensitive });
        if (xy[1] && xy[1] !== ".") unstaged.push({ path: newPath, status: xy[1], sensitive });
        continue;
      }

      if (entry.startsWith("u ")) {
        const parts = entry.split(" ");
        const filePath = parts.slice(10).join(" ");
        if (!filePath) continue;
        dirtySet.add(filePath);
        unstaged.push({ path: filePath, status: "U", sensitive: isSensitiveFilePath(filePath) });
        continue;
      }

      if (entry.startsWith("? ")) {
        const filePath = entry.slice(2);
        if (!filePath) continue;
        dirtySet.add(filePath);
        untracked.push({ path: filePath, status: "?", sensitive: isSensitiveFilePath(filePath) });
      }
    }

    const branches = branchesRes.exitCode === 0
      ? branchesRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean)
      : [];
    // Include active unborn branch (0 commits yet) so UI selectors never show an empty list.
    if (!detached && branch && branch !== "(unknown)" && !branches.includes(branch)) {
      branches.unshift(branch);
    }
    const hasRemote = remoteRes.exitCode === 0 && remoteRes.stdout.trim().length > 0;

    return {
      project: projectName,
      projectId,
      initialized: true,
      branch,
      detached,
      branches,
      staged,
      unstaged,
      untracked,
      ahead,
      behind,
      hasRemote,
      dirtyCount: dirtySet.size,
    };
  }

  async initRepo(
    projectName: string,
    projectId: string,
    projectPath: string
  ): Promise<{ initialized: true; createdGitignore: boolean; status: GitStatusResponse }> {
    const projectRealRoot = await resolveProjectDir(this.projectsRoot, projectPath);
    const { initialized } = await this.verifyRepoAtRoot(projectRealRoot);

    if (!initialized) {
      let initRes = await runGitCmd(["init", "-b", "main"], projectRealRoot);
      if (initRes.exitCode !== 0) {
        initRes = await runGitCmd(["init"], projectRealRoot);
      }
      if (initRes.exitCode !== 0) {
        throw new GitServiceError("GIT_INIT_FAILED", redactSensitive(initRes.stderr.trim() || "git init failed"), 500);
      }
    }

    let createdGitignore = false;
    const gitignorePath = join(projectRealRoot, ".gitignore");
    if (!existsSync(gitignorePath)) {
      await writeFile(gitignorePath, DEFAULT_PROJECT_GITIGNORE, "utf8");
      createdGitignore = true;
    }

    const status = await this.getStatus(projectName, projectId, projectRealRoot);
    return { initialized: true, createdGitignore, status };
  }

  async getDiff(
    projectName: string,
    projectId: string,
    projectPath: string,
    rawPath?: string,
    stagedFlag?: boolean
  ): Promise<GitDiffResponse> {
    const projectRealRoot = await this.ensureInitialized(projectPath);

    if (!rawPath) {
      const args = stagedFlag ? ["diff", "--no-color", "--cached"] : ["diff", "--no-color"];
      const res = await runGitCmd(args, projectRealRoot);
      if (res.exitCode !== 0) {
        throw new GitServiceError("GIT_DIFF_FAILED", redactSensitive(res.stderr.trim() || "git diff failed"), 500);
      }
      const { text, truncated } = truncateText(res.stdout, MAX_DIFF_BYTES);
      return {
        project: projectName,
        projectId,
        path: null,
        staged: Boolean(stagedFlag),
        unifiedDiff: text,
        oldText: "",
        newText: "",
        truncated,
      };
    }

    const resolved = await resolveInProjectJail(projectRealRoot, rawPath, {
      allowEmpty: false,
      mustExist: false,
    });
    assertNotProtectedPath(resolved.relPath, "diff");

    // Helper for reading git object text (returns "" if absent)
    const showObject = async (spec: string): Promise<string> => {
      const r = await runGitCmd(["show", spec], projectRealRoot);
      if (r.exitCode !== 0) return "";
      return truncateText(r.stdout, Math.min(this.maxFileBytes, MAX_DIFF_BYTES)).text;
    };

    const readWorktree = async (): Promise<string> => {
      try {
        const info = await lstat(resolved.absPath);
        if (!info.isFile() || info.isSymbolicLink()) return "";
        if (info.size > this.maxFileBytes) return "[File too large to display diff]";
        return await readFile(resolved.absPath, "utf8");
      } catch {
        return "";
      }
    };

    // Check if file is untracked
    const lsFilesRes = await runGitCmd(["ls-files", "--error-unmatch", "--", resolved.relPath], projectRealRoot);
    const isTracked = lsFilesRes.exitCode === 0;

    if (!isTracked && !stagedFlag) {
      const content = await readWorktree();
      const { text: safeNew, truncated } = truncateText(content, MAX_DIFF_BYTES);
      const unified = buildUntrackedUnifiedDiff(resolved.relPath, safeNew);
      return {
        project: projectName,
        projectId,
        path: resolved.relPath,
        staged: false,
        unifiedDiff: truncateText(unified, MAX_DIFF_BYTES).text,
        oldText: "",
        newText: safeNew,
        truncated,
      };
    }

    let useStaged = Boolean(stagedFlag);
    let diffRes = await runGitCmd(
      useStaged
        ? ["diff", "--no-color", "--cached", "--", resolved.relPath]
        : ["diff", "--no-color", "--", resolved.relPath],
      projectRealRoot
    );

    // If caller didn't specify staged=true and unstaged diff is empty, surface staged diff automatically
    if (stagedFlag === undefined && diffRes.exitCode === 0 && !diffRes.stdout.trim()) {
      const stagedCheck = await runGitCmd(
        ["diff", "--no-color", "--cached", "--", resolved.relPath],
        projectRealRoot
      );
      if (stagedCheck.exitCode === 0 && stagedCheck.stdout.trim()) {
        useStaged = true;
        diffRes = stagedCheck;
      }
    }

    const oldText = useStaged
      ? await showObject(`HEAD:${resolved.relPath}`)
      : await showObject(`:${resolved.relPath}`);
    const newText = useStaged
      ? await showObject(`:${resolved.relPath}`)
      : await readWorktree();

    const { text: unifiedDiff, truncated } = truncateText(diffRes.stdout, MAX_DIFF_BYTES);
    return {
      project: projectName,
      projectId,
      path: resolved.relPath,
      staged: useStaged,
      unifiedDiff,
      oldText,
      newText,
      truncated,
    };
  }

  async stage(
    projectName: string,
    projectId: string,
    projectPath: string,
    input: { paths?: string[]; all?: boolean; action: "stage" | "unstage" }
  ): Promise<GitStatusResponse> {
    const projectRealRoot = await this.ensureInitialized(projectPath);

    const validatedPaths: string[] = [];
    if (!input.all && input.paths) {
      for (const raw of input.paths) {
        const resolved = await resolveInProjectJail(projectRealRoot, raw, {
          allowEmpty: false,
          mustExist: false,
        });
        assertNotProtectedPath(resolved.relPath, input.action);
        validatedPaths.push(resolved.relPath);
      }
    }

    if (input.action === "stage") {
      const args = input.all ? ["add", "-A"] : ["add", "-A", "--", ...validatedPaths];
      const res = await runGitCmd(args, projectRealRoot);
      if (res.exitCode !== 0) {
        throw new GitServiceError("GIT_STAGE_FAILED", redactSensitive(res.stderr.trim() || "git add failed"), 400);
      }
    } else {
      const hasHead = (await runGitCmd(["rev-parse", "--verify", "HEAD"], projectRealRoot)).exitCode === 0;
      const args = hasHead
        ? input.all
          ? ["reset", "-q", "HEAD"]
          : ["reset", "-q", "HEAD", "--", ...validatedPaths]
        : input.all
          ? ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", "."]
          : ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...validatedPaths];

      const res = await runGitCmd(args, projectRealRoot);
      if (res.exitCode !== 0) {
        throw new GitServiceError("GIT_UNSTAGE_FAILED", redactSensitive(res.stderr.trim() || "git unstage failed"), 400);
      }
    }

    return this.getStatus(projectName, projectId, projectRealRoot);
  }

  async commit(
    projectName: string,
    projectId: string,
    projectPath: string,
    message: string
  ): Promise<{ ok: true; commitHash: string; message: string; status: GitStatusResponse }> {
    const projectRealRoot = await this.ensureInitialized(projectPath);
    const trimmed = message.trim();
    if (!trimmed) {
      throw new GitServiceError("EMPTY_COMMIT_MESSAGE", "Commit message cannot be empty.", 400);
    }

    const stagedCheck = await runGitCmd(["diff", "--cached", "--quiet"], projectRealRoot);
    if (stagedCheck.exitCode === 0) {
      throw new GitServiceError("NOTHING_STAGED", "No staged changes to commit.", 400);
    }

    const [nameRes, emailRes] = await Promise.all([
      runGitCmd(["config", "--get", "user.name"], projectRealRoot),
      runGitCmd(["config", "--get", "user.email"], projectRealRoot),
    ]);

    const extraEnv: Record<string, string> = {};
    if (nameRes.exitCode !== 0 || !nameRes.stdout.trim()) {
      extraEnv.GIT_AUTHOR_NAME = FALLBACK_AUTHOR_NAME;
      extraEnv.GIT_COMMITTER_NAME = FALLBACK_AUTHOR_NAME;
    }
    if (emailRes.exitCode !== 0 || !emailRes.stdout.trim()) {
      extraEnv.GIT_AUTHOR_EMAIL = FALLBACK_AUTHOR_EMAIL;
      extraEnv.GIT_COMMITTER_EMAIL = FALLBACK_AUTHOR_EMAIL;
    }

    const commitRes = await runGitCmd(["commit", "-m", trimmed], projectRealRoot, { extraEnv });
    if (commitRes.exitCode !== 0) {
      throw new GitServiceError(
        "GIT_COMMIT_FAILED",
        redactSensitive(commitRes.stderr.trim() || commitRes.stdout.trim() || "git commit failed"),
        400
      );
    }

    const shaRes = await runGitCmd(["rev-parse", "HEAD"], projectRealRoot);
    const commitHash = shaRes.exitCode === 0 ? shaRes.stdout.trim() : "";
    const status = await this.getStatus(projectName, projectId, projectRealRoot);
    return { ok: true, commitHash, message: trimmed, status };
  }

  async switchOrCreateBranch(
    projectName: string,
    projectId: string,
    projectPath: string,
    branchName: string,
    create: boolean
  ): Promise<{ ok: true; branch: string; status: GitStatusResponse }> {
    const projectRealRoot = await this.ensureInitialized(projectPath);
    const trimmed = branchName.trim();

    if (!trimmed || trimmed.startsWith("-") || trimmed.includes("\0") || trimmed.includes("..")) {
      throw new GitServiceError("INVALID_BRANCH_NAME", "Invalid branch name.", 400);
    }

    const checkRef = await runGitCmd(["check-ref-format", "--branch", trimmed], projectRealRoot);
    if (checkRef.exitCode !== 0) {
      throw new GitServiceError("INVALID_BRANCH_NAME", "Branch name is not a valid Git ref.", 400);
    }

    if (create) {
      const createRes = await runGitCmd(["switch", "-c", trimmed], projectRealRoot);
      if (createRes.exitCode !== 0) {
        throw new GitServiceError(
          "GIT_BRANCH_CREATE_FAILED",
          redactSensitive(createRes.stderr.trim() || "Failed to create branch."),
          400
        );
      }
    } else {
      // Allow re-selecting the active unborn branch (0 commits yet) without failing show-ref.
      const currentStatus = await this.getStatus(projectName, projectId, projectRealRoot);
      if (!currentStatus.detached && currentStatus.branch === trimmed) {
        return { ok: true, branch: trimmed, status: currentStatus };
      }
      const existsRes = await runGitCmd(
        ["show-ref", "--verify", "--quiet", `refs/heads/${trimmed}`],
        projectRealRoot
      );
      if (existsRes.exitCode !== 0) {
        throw new GitServiceError("BRANCH_NOT_FOUND", `Local branch '${trimmed}' does not exist.`, 404);
      }
      const switchRes = await runGitCmd(["switch", trimmed], projectRealRoot);
      if (switchRes.exitCode !== 0) {
        throw new GitServiceError(
          "GIT_BRANCH_SWITCH_FAILED",
          redactSensitive(switchRes.stderr.trim() || "Failed to switch branch."),
          409
        );
      }
    }

    const status = await this.getStatus(projectName, projectId, projectRealRoot);
    return { ok: true, branch: trimmed, status };
  }

  async push(
    projectName: string,
    projectId: string,
    projectPath: string
  ): Promise<{ ok: true; output: string; status: GitStatusResponse }> {
    return this.runRemoteAction("push", projectName, projectId, projectPath);
  }

  async pull(
    projectName: string,
    projectId: string,
    projectPath: string
  ): Promise<{ ok: true; output: string; status: GitStatusResponse }> {
    return this.runRemoteAction("pull", projectName, projectId, projectPath);
  }

  private async runRemoteAction(
    action: "push" | "pull",
    projectName: string,
    projectId: string,
    projectPath: string
  ): Promise<{ ok: true; output: string; status: GitStatusResponse }> {
    const projectRealRoot = await this.ensureInitialized(projectPath);

    const remoteRes = await runGitCmd(["remote"], projectRealRoot);
    if (remoteRes.exitCode !== 0 || !remoteRes.stdout.trim()) {
      throw new GitServiceError(
        "NO_REMOTE",
        `No Git remote is configured. Add a remote before running git ${action}.`,
        400
      );
    }

    const res = await runGitCmd([action], projectRealRoot, { timeoutMs: REMOTE_TIMEOUT_MS });
    if (res.timedOut) {
      throw new GitServiceError(
        "GIT_REMOTE_TIMEOUT",
        `git ${action} timed out after ${REMOTE_TIMEOUT_MS / 1000}s.`,
        504
      );
    }

    if (res.exitCode !== 0) {
      const combined = redactSensitive(`${res.stderr}\n${res.stdout}`.trim());
      if (/could not read username|authentication failed|permission denied|fatal: could not read password/i.test(combined)) {
        throw new GitServiceError(
          "AUTH_FAILED",
          `Git authentication is not configured or was rejected for ${action}.`,
          401
        );
      }
      if (/no upstream branch|has no upstream/i.test(combined)) {
        throw new GitServiceError(
          "NO_UPSTREAM",
          `Current branch has no upstream tracking branch configured for ${action}.`,
          400
        );
      }
      if (/non-fast-forward|merge conflict|conflict|fetch first|rejected/i.test(combined)) {
        throw new GitServiceError(
          "CONFLICT",
          combined || `git ${action} rejected due to remote divergence or conflict.`,
          409
        );
      }
      throw new GitServiceError("GIT_REMOTE_ERROR", combined || `git ${action} failed.`, 502);
    }

    const status = await this.getStatus(projectName, projectId, projectRealRoot);
    return {
      ok: true,
      output: redactSensitive(`${res.stdout}\n${res.stderr}`.trim() || `git ${action} succeeded.`),
      status,
    };
  }
}
