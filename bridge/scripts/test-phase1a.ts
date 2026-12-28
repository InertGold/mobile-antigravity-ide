import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { EventStore } from "../src/db/store.ts";
import { ShadowCheckpointManager } from "../src/git/checkpoints.ts";

const BASE_URL = process.env.BRIDGE_URL || "http://127.0.0.1:8787";
const PROJECTS_ROOT = process.env.PROJECTS_ROOT || "/home/vscode/projects";
const CHECKPOINTS_DIR = process.env.CHECKPOINTS_DIR || `${homedir()}/.mobile-agy-ide/checkpoints`;
const OUT_FILE = process.env.OUT_FILE || "/tmp/phase1a-report.json";
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;

interface CheckResult {
  name: string;
  passed: boolean;
  details?: unknown;
}

const checks: CheckResult[] = [];

function record(name: string, passed: boolean, details?: unknown): void {
  checks.push({ name, passed, details });
  console.log(`[phase1a-test] ${passed ? "PASS" : "FAIL"} — ${name}`);
  if (!passed && details !== undefined) {
    console.log("  details:", JSON.stringify(details));
  }
}

async function runGitRaw(args: string[], cwd: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@local",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@local",
      GIT_TERMINAL_PROMPT: "0",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(""),
    proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(""),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function run(): Promise<void> {
  const stamp = Date.now();
  const nonGitProjectName = `p1a-nongit-${stamp}`;
  const nonGitDir = join(PROJECTS_ROOT, nonGitProjectName);
  const testProjectName = `p1a-suite-${stamp}`;
  const testProjectDir = join(PROJECTS_ROOT, testProjectName);
  const tmpDbPath = `/tmp/p1a-test-${stamp}.db`;
  const tmpCpDir = `/tmp/p1a-cp-${stamp}`;

  const createdPathsToClean: string[] = [nonGitDir, testProjectDir, tmpCpDir, tmpDbPath, `${tmpDbPath}-wal`, `${tmpDbPath}-shm`];
  const shadowRepoForProject = join(CHECKPOINTS_DIR, `${testProjectName}.git`);
  createdPathsToClean.push(shadowRepoForProject);

  try {
    // ---------- 1. Non-Git folder status + init creates default .gitignore ----------
    await mkdir(nonGitDir, { recursive: true });
    await writeFile(join(nonGitDir, "index.js"), "console.log('hi');\n", "utf8");

    const nonGitStatusRes = await fetch(`${BASE_URL}/api/git/status?project=${encodeURIComponent(nonGitProjectName)}`);
    const nonGitStatus = (await nonGitStatusRes.json()) as { initialized: boolean; branch: string | null; dirtyCount: number };
    record(
      "GET /api/git/status handles non-git folder gracefully",
      nonGitStatusRes.status === 200 && nonGitStatus.initialized === false && nonGitStatus.dirtyCount === 0,
      nonGitStatus
    );

    const initRes = await fetch(`${BASE_URL}/api/git/init`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: nonGitProjectName }),
    });
    const initData = (await initRes.json()) as { initialized: boolean; createdGitignore: boolean; status: { initialized: boolean } };
    const gitignoreContent = existsSync(join(nonGitDir, ".gitignore"))
      ? await readFile(join(nonGitDir, ".gitignore"), "utf8")
      : "";
    record(
      "POST /api/git/init creates repo + safe default .gitignore",
      initRes.status === 200 &&
        initData.initialized === true &&
        initData.createdGitignore === true &&
        gitignoreContent.includes(".env") &&
        gitignoreContent.includes(".env.*") &&
        gitignoreContent.includes("node_modules/"),
      { status: initRes.status, createdGitignore: initData.createdGitignore }
    );

    // ---------- 2. Create project via API for CRUD + Git tests ----------
    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: testProjectName }),
    });
    const projJson = (await projRes.json()) as { project: { id: string; name: string; path: string } };
    const projectId = projJson.project?.id;
    record("POST /api/projects creates test project", projRes.status === 201 && Boolean(projectId), projJson.project);

    // ---------- 3. File CRUD + Jail / Traversal / .git Protection ----------
    const createDirRes = await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: "src/components", kind: "dir" }),
    });
    const createFileRes = await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: "src/components/hello.ts", kind: "file", content: "export const v = 1;\n" }),
    });
    const dupFileRes = await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: "src/components/hello.ts", kind: "file", content: "dup" }),
    });
    record(
      "POST /api/file/create creates dir, nested file, and rejects duplicates (409)",
      createDirRes.status === 201 && createFileRes.status === 201 && dupFileRes.status === 409,
      { dir: createDirRes.status, file: createFileRes.status, dup: dupFileRes.status }
    );

    const renameRes = await fetch(`${BASE_URL}/api/file/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, from: "src/components/hello.ts", to: "src/components/greeting.ts" }),
    });
    const readRenamedRes = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent("src/components/greeting.ts")}`
    );
    const renamedJson = (await readRenamedRes.json()) as { content: string };
    record(
      "POST /api/file/rename moves file inside jail",
      renameRes.status === 200 &&
        readRenamedRes.status === 200 &&
        renamedJson.content === "export const v = 1;\n" &&
        !existsSync(join(testProjectDir, "src/components/hello.ts")),
      { renameStatus: renameRes.status, readStatus: readRenamedRes.status }
    );

    // Self-move check
    const selfMoveRes = await fetch(`${BASE_URL}/api/file/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, from: "src", to: "src/nested" }),
    });
    record("POST /api/file/rename blocks moving dir into itself", selfMoveRes.status === 400, { status: selfMoveRes.status });

    // Create temp file & delete, then delete dir recursively
    await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: "tmp-dir/a.txt", kind: "file", content: "x" }),
    });
    const delFileRes = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent("tmp-dir/a.txt")}`,
      { method: "DELETE" }
    );
    const delDirRes = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent("tmp-dir")}`,
      { method: "DELETE" }
    );
    record(
      "DELETE /api/file removes file and directory recursively",
      delFileRes.status === 200 && delDirRes.status === 200 && !existsSync(join(testProjectDir, "tmp-dir")),
      { file: delFileRes.status, dir: delDirRes.status }
    );

    // Traversal + .git + root deletion rejection
    const escapeTarget = `/tmp/p1a-escape-${stamp}.txt`;
    await rm(escapeTarget, { force: true });
    createdPathsToClean.push(escapeTarget);
    const symlinkDir = join(testProjectDir, "sym-escape");
    await symlink("/tmp", symlinkDir);

    const badCreate1 = await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: `../p1a-escape-${stamp}.txt`, kind: "file", content: "pwn" }),
    });
    const badCreate2 = await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: ".git/hooks/evil", kind: "file", content: "pwn" }),
    });
    const symEscapeFile = `/tmp/p1a-sym-should-not-exist-${stamp}.txt`;
    createdPathsToClean.push(symEscapeFile);
    const badCreateSym = await fetch(`${BASE_URL}/api/file/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: `sym-escape/p1a-sym-should-not-exist-${stamp}.txt`, kind: "file", content: "pwn" }),
    });
    const badRename = await fetch(`${BASE_URL}/api/file/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, from: "src/components/greeting.ts", to: "../evil.ts" }),
    });
    const badDelRoot = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=.`,
      { method: "DELETE" }
    );
    const badDelGit = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=.git`,
      { method: "DELETE" }
    );
    const badDelGitCfg = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=.git/config`,
      { method: "DELETE" }
    );
    const badDelTrav = await fetch(
      `${BASE_URL}/api/file?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent("../../etc/passwd")}`,
      { method: "DELETE" }
    );
    const badPutGit = await fetch(`${BASE_URL}/api/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, path: ".git/config", content: "pwn" }),
    });

    record(
      "File CRUD rejects traversal, symlink parent escape, root delete & .git mutations",
      [badCreate1, badCreate2, badCreateSym, badRename, badDelRoot, badDelGit, badDelGitCfg, badDelTrav, badPutGit].every(
        (r) => r.status === 400 || r.status === 403
      ) &&
        !existsSync(escapeTarget) &&
        !existsSync(symEscapeFile) &&
        existsSync(join(testProjectDir, ".git")),
      {
        createTrav: badCreate1.status,
        createGit: badCreate2.status,
        createSym: badCreateSym.status,
        renameTrav: badRename.status,
        delRoot: badDelRoot.status,
        delGit: badDelGit.status,
        delGitCfg: badDelGitCfg.status,
        delTrav: badDelTrav.status,
        putGit: badPutGit.status,
      }
    );
    await rm(symlinkDir, { force: true });

    // ---------- 4. Jailed Git Workflow & Argument Injection Safety ----------
    await fetch(`${BASE_URL}/api/git/init`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName }),
    });

    const stageRes = await fetch(`${BASE_URL}/api/git/stage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, all: true, action: "stage" }),
    });
    const stageJson = (await stageRes.json()) as { ok: boolean; status: { staged: Array<{ path: string }> } };

    // Commit message with shell metacharacters — must NOT execute
    const injectMarker = `/tmp/p1a-inject-${stamp}`;
    createdPathsToClean.push(injectMarker);
    const commitRes = await fetch(`${BASE_URL}/api/git/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, message: `init $(touch ${injectMarker})` }),
    });
    const commitJson = (await commitRes.json()) as { ok: boolean; commitHash: string; status: { branch: string | null; dirtyCount: number } };
    const defaultBranch = commitJson.status.branch || "main";
    const logAfterInit = await runGitRaw(["log", "--format=%an <%ae> %s"], testProjectDir);
    record(
      "Git stage + commit works with fallback author & resists shell injection",
      stageRes.status === 200 &&
        stageJson.status.staged.length >= 1 &&
        commitRes.status === 200 &&
        /^[0-9a-f]{40}$/i.test(commitJson.commitHash) &&
        commitJson.status.dirtyCount === 0 &&
        !existsSync(injectMarker) &&
        logAfterInit.stdout.includes(`init $(touch ${injectMarker})`) &&
        logAfterInit.stdout.includes("dev@antigravity.local"),
      {
        stageCount: stageJson.status.staged.length,
        commitStatus: commitRes.status,
        dirtyAfter: commitJson.status.dirtyCount,
        injectCreated: existsSync(injectMarker),
        log: logAfterInit.stdout.trim(),
      }
    );

    // Modify file and verify diff endpoint
    await writeFile(join(testProjectDir, "src/components/greeting.ts"), "export const v = 2;\n", "utf8");
    const diffRes = await fetch(
      `${BASE_URL}/api/git/diff?project=${encodeURIComponent(testProjectName)}&path=${encodeURIComponent("src/components/greeting.ts")}`
    );
    const diffJson = (await diffRes.json()) as { oldText: string; newText: string; unifiedDiff: string };
    record(
      "GET /api/git/diff returns unified diff + oldText/newText",
      diffRes.status === 200 &&
        diffJson.oldText === "export const v = 1;\n" &&
        diffJson.newText === "export const v = 2;\n" &&
        diffJson.unifiedDiff.includes("-export const v = 1;") &&
        diffJson.unifiedDiff.includes("+export const v = 2;"),
      { status: diffRes.status }
    );

    // Stage/unstage single file
    await fetch(`${BASE_URL}/api/git/stage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, paths: ["src/components/greeting.ts"], action: "stage" }),
    });
    const unstageRes = await fetch(`${BASE_URL}/api/git/stage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, paths: ["src/components/greeting.ts"], action: "unstage" }),
    });
    const unstageJson = (await unstageRes.json()) as { status: { staged: unknown[]; unstaged: Array<{ path: string }> } };
    record(
      "POST /api/git/stage toggles stage and unstage for specific path",
      unstageRes.status === 200 &&
        unstageJson.status.staged.length === 0 &&
        unstageJson.status.unstaged.some((f) => f.path === "src/components/greeting.ts"),
      unstageJson.status
    );

    // Branch creation, switch, and argument-injection rejection
    const badBranchRes = await fetch(`${BASE_URL}/api/git/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, name: "--upload-pack=evil", create: true }),
    });
    const branchCreateRes = await fetch(`${BASE_URL}/api/git/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, name: "feat/phase1a", create: true }),
    });
    const branchCreateJson = (await branchCreateRes.json()) as { branch: string; status: { branch: string; branches: string[] } };
    const branchSwitchRes = await fetch(`${BASE_URL}/api/git/branch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName, name: defaultBranch, create: false }),
    });
    const branchSwitchJson = (await branchSwitchRes.json()) as { branch?: string; status?: { branch: string }; error?: string };
    record(
      "POST /api/git/branch creates/switches branch and blocks flag injection",
      badBranchRes.status === 400 &&
        branchCreateRes.status === 200 &&
        branchCreateJson.status.branch === "feat/phase1a" &&
        branchSwitchRes.status === 200 &&
        branchSwitchJson.status?.branch === defaultBranch,
      {
        defaultBranch,
        badBranchStatus: badBranchRes.status,
        created: branchCreateJson.status.branch,
        switchStatus: branchSwitchRes.status,
        switched: branchSwitchJson.status?.branch ?? branchSwitchJson.error,
      }
    );

    // Push/pull without remote returns structured NO_REMOTE error
    const pushNoRemoteRes = await fetch(`${BASE_URL}/api/git/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName }),
    });
    const pushNoRemoteJson = (await pushNoRemoteRes.json()) as { ok: boolean; code: string; error: string };
    const pullNoRemoteRes = await fetch(`${BASE_URL}/api/git/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: testProjectName }),
    });
    const pullNoRemoteJson = (await pullNoRemoteRes.json()) as { ok: boolean; code: string };
    record(
      "POST /api/git/push & pull return clean NO_REMOTE errors without remote",
      pushNoRemoteRes.status === 400 &&
        pushNoRemoteJson.code === "NO_REMOTE" &&
        pullNoRemoteRes.status === 400 &&
        pullNoRemoteJson.code === "NO_REMOTE",
      { push: pushNoRemoteJson, pull: pullNoRemoteJson }
    );

    // Git path injection guard on diff & stage
    const diffInjectRes = await fetch(
      `${BASE_URL}/api/git/diff?project=${encodeURIComponent(testProjectName)}&path=${encodeURIComponent("--output=/tmp/pwn")}`
    );
    const diffTravRes = await fetch(
      `${BASE_URL}/api/git/diff?project=${encodeURIComponent(testProjectName)}&path=${encodeURIComponent("../../etc/passwd")}`
    );
    const diffInjectOk = !existsSync("/tmp/pwn") && diffTravRes.status === 403 && (diffInjectRes.status === 200 || diffInjectRes.status === 400 || diffInjectRes.status === 403);
    record("GET /api/git/diff resists --output flag injection and traversal", diffInjectOk, {
      flagStatus: diffInjectRes.status,
      travStatus: diffTravRes.status,
      pwnExists: existsSync("/tmp/pwn"),
    });

    // ---------- 5. Shadow-Git Checkpoint & Turn Rewind Engine ----------
    // Reset greeting.ts to clean state & record project's exact .git log before checkpointing
    await writeFile(join(testProjectDir, "src/components/greeting.ts"), "export const v = 1;\n", "utf8");
    await writeFile(join(testProjectDir, "to-be-deleted.txt"), "keep me across rewind\n", "utf8");
    await mkdir(join(testProjectDir, "node_modules", "fake-pkg"), { recursive: true });
    await writeFile(join(testProjectDir, "node_modules", "fake-pkg", "index.js"), "module.exports = 42;\n", "utf8");

    const gitLogBefore = await runGitRaw(["log", "--all", "--format=%H %s"], testProjectDir);
    const gitRefsBefore = await runGitRaw(["show-ref"], testProjectDir);

    const tmpStore = new EventStore(tmpDbPath);
    const projRec = tmpStore.upsertProject(testProjectName, testProjectDir);
    const sessRec = tmpStore.createSession(projRec.id, null);
    const cpMgr = new ShadowCheckpointManager(PROJECTS_ROOT, tmpCpDir, tmpStore);

    const cp = await cpMgr.createCheckpoint({
      sessionId: sessRec.id,
      projectId: projRec.id,
      projectName: projRec.name,
      projectPath: projRec.path,
      promptPreview: "Edit greeting and add new file",
    });

    // Simulate an AI turn: edit existing file, delete an existing file, create a brand-new nested file, and modify node_modules/
    await writeFile(join(testProjectDir, "src/components/greeting.ts"), "export const v = 999;\n", "utf8");
    await rm(join(testProjectDir, "to-be-deleted.txt"));
    await mkdir(join(testProjectDir, "generated", "nested"), { recursive: true });
    await writeFile(join(testProjectDir, "generated", "nested", "ai-created.ts"), "export const ai = true;\n", "utf8");
    await writeFile(join(testProjectDir, "node_modules", "fake-pkg", "index.js"), "module.exports = 99;\n", "utf8");

    const preview = await cpMgr.previewRewind(sessRec.id, cp.checkpointId);
    const hasModify = preview.files.some((f) => f.path === "src/components/greeting.ts" && f.action === "modify");
    const hasRestore = preview.files.some((f) => f.path === "to-be-deleted.txt" && f.action === "restore");
    const hasDelete = preview.files.some((f) => f.path === "generated/nested/ai-created.ts" && f.action === "delete");
    const excludesNodeModules = !preview.files.some((f) => f.path.includes("node_modules"));
    record(
      "Shadow-Git preview lists modify/restore/delete and ignores node_modules/",
      hasModify && hasRestore && hasDelete && excludesNodeModules,
      preview
    );

    const rewound = await cpMgr.rewindToCheckpoint(sessRec.id, cp.checkpointId);
    const greetingAfter = await readFile(join(testProjectDir, "src/components/greeting.ts"), "utf8");
    const restoredAfter = await readFile(join(testProjectDir, "to-be-deleted.txt"), "utf8");
    const aiFileGone = !existsSync(join(testProjectDir, "generated/nested/ai-created.ts"));
    const aiDirPruned = !existsSync(join(testProjectDir, "generated"));
    const nodeModulesUntouched =
      (await readFile(join(testProjectDir, "node_modules", "fake-pkg", "index.js"), "utf8")) === "module.exports = 99;\n";

    const gitLogAfter = await runGitRaw(["log", "--all", "--format=%H %s"], testProjectDir);
    const gitRefsAfter = await runGitRaw(["show-ref"], testProjectDir);

    record(
      "Shadow-Git rewind restores edited/deleted files, removes new files, preserves node_modules/ & project .git history",
      greetingAfter === "export const v = 1;\n" &&
        restoredAfter === "keep me across rewind\n" &&
        aiFileGone &&
        aiDirPruned &&
        nodeModulesUntouched &&
        gitLogBefore.stdout === gitLogAfter.stdout &&
        gitRefsBefore.stdout === gitRefsAfter.stdout,
      {
        greetingAfter,
        restoredExists: existsSync(join(testProjectDir, "to-be-deleted.txt")),
        aiFileGone,
        aiDirPruned,
        nodeModulesUntouched,
        gitLogUnchanged: gitLogBefore.stdout === gitLogAfter.stdout,
        gitRefsUnchanged: gitRefsBefore.stdout === gitRefsAfter.stdout,
        rewound,
      }
    );

    // Ensure REST checkpoints endpoint responds cleanly for a real bridge session (no email leaks)
    const sessionsRes = await fetch(`${BASE_URL}/api/sessions?projectId=${encodeURIComponent(projectId)}`);
    const sessList = (await sessionsRes.json()) as { sessions: Array<{ id: string }> };
    const healthText = await (await fetch(`${BASE_URL}/api/health`)).text();
    const missingCpRes = await fetch(`${BASE_URL}/api/sessions/does-not-exist/checkpoints`);
    record(
      "REST checkpoints route returns 404 for unknown session and health leaks no emails",
      missingCpRes.status === 404 && !EMAIL_RE.test(healthText) && sessionsRes.status === 200,
      { missingCpStatus: missingCpRes.status, sessionsCount: sessList.sessions.length }
    );

    tmpStore.close();

    const passed = checks.every((c) => c.passed);
    const report = {
      passed,
      totalChecks: checks.length,
      passedChecks: checks.filter((c) => c.passed).length,
      checks,
    };
    await writeFile(OUT_FILE, JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log("\n=== PHASE 1A BACKEND VERIFICATION REPORT ===");
    console.log(JSON.stringify({ passed: report.passed, totalChecks: report.totalChecks, passedChecks: report.passedChecks }, null, 2));
    if (!passed) process.exitCode = 1;
  } finally {
    for (const p of createdPathsToClean) {
      await rm(p, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

run().catch((err) => {
  console.error("[phase1a-test] FAILED:", err);
  process.exit(1);
});
