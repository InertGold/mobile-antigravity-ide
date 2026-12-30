/**
 * v1.1 Automated Verification Suite
 *
 * Tests:
 * 1. Missing project auto-pruning (GET /api/projects & GET /api/files returning 404, not 500)
 * 2. Project archive .tar.gz streaming (excluding node_modules/, .next/, dist/, .venv/, .env*)
 * 3. Jailed project delete (kills processes, removes shadow-git repo, DB rows, preview errors; blocks traversal & symlinks)
 * 4. POST /api/keepalive (204 No Content, no permissive CORS)
 * 5. Skills CRUD + traversal/symlink rejection
 * 6. Artifacts listing + jailed content read + extension/symlink/traversal blocking
 * 7. Preview runtime error capture (capture.js, CORS strictly scoped, POST/GET/DELETE, sanitization, ring-buffer cap of 25)
 * 8. Live smoke check against running bridge on BRIDGE_URL (default http://127.0.0.1:8787)
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpSessionManager } from "../src/acp/manager.ts";
import { AgyCliService } from "../src/cli/agy-cli.ts";
import { AgyAuthFlowManager } from "../src/cli/auth-flow.ts";
import type { BridgeConfig } from "../src/config.ts";
import { ConfigManager } from "../src/config/manager.ts";
import { EventStore } from "../src/db/store.ts";
import { ShadowCheckpointManager } from "../src/git/checkpoints.ts";
import { JailedGitService } from "../src/git/service.ts";
import { MAX_PREVIEW_ERRORS_PER_PROJECT, PreviewErrorBuffer } from "../src/runtime/preview-errors.ts";
import { ProcessManager } from "../src/runtime/process-manager.ts";
import { createBridgeApp } from "../src/server.ts";
import type { ArtifactContentResponse, ArtifactRecord, PreviewErrorRecord, ProjectRecord, SkillFileRecord } from "../src/types.ts";
import { WsHub } from "../src/ws/hub.ts";

const BASE_URL = process.env.BRIDGE_URL || "http://127.0.0.1:8787";

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

async function listTarEntries(gzBytes: Uint8Array, tempDir: string): Promise<string[]> {
  const archivePath = join(tempDir, `archive-${Date.now()}-${Math.random().toString(36).slice(2)}.tar.gz`);
  await writeFile(archivePath, gzBytes);
  const proc = Bun.spawn(["tar", "-tzf", archivePath], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  await rm(archivePath, { force: true });
  assert.equal(exitCode, 0, `tar -tzf failed: ${stderr}`);
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

async function main(): Promise<void> {
  const sandbox = await mkdtemp(join(tmpdir(), "v1-1-test-"));
  const projectsRoot = join(sandbox, "projects");
  const checkpointsDir = join(sandbox, "checkpoints");
  const outsideDir = join(sandbox, "outside");
  const dbPath = join(sandbox, "state.db");
  const mcpPath = join(sandbox, "gemini-config", "mcp_config.json");

  await mkdir(projectsRoot, { recursive: true });
  await mkdir(checkpointsDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(outsideDir, "secret.md"), "# Secret outside project\n", "utf8");

  const config: BridgeConfig = {
    port: 0,
    host: "127.0.0.1",
    projectsRoot,
    dbPath,
    checkpointsDir,
    appDistDir: join(sandbox, "no-dist"),
    agyBin: "agy",
    permissionTimeoutMs: 5000,
    turnTimeoutMs: 10_000,
    usageCacheTtlMs: 60_000,
    authCacheTtlMs: 60_000,
    maxFileBytes: 2 * 1024 * 1024,
    maxRunningProcesses: 3,
    mcpConfigPath: mcpPath,
    circuitBreakerThreshold: 3,
    circuitBreakerCooldownMs: 1000,
    maxPromptsPerSession: 10,
  };

  const store = new EventStore(dbPath);
  const hub = new WsHub(store);
  const cli = new AgyCliService({
    agyBin: "agy",
    authCacheTtlMs: 60_000,
    usageCacheTtlMs: 60_000,
  });
  const authFlow = new AgyAuthFlowManager({ agyBin: "agy", authCache: cli });
  const checkpoints = new ShadowCheckpointManager(projectsRoot, checkpointsDir, store);
  const git = new JailedGitService(projectsRoot, config.maxFileBytes);
  const processes = new ProcessManager(projectsRoot, 3);
  const previewErrors = new PreviewErrorBuffer();
  const configManager = new ConfigManager(projectsRoot, mcpPath);
  const sessions = new AcpSessionManager(config, store, hub, checkpoints);

  const app = createBridgeApp({
    config,
    store,
    hub,
    sessions,
    cli,
    authFlow,
    checkpoints,
    git,
    processes,
    configManager,
    previewErrors,
  });

  const reqJson = async <T>(
    path: string,
    init?: RequestInit
  ): Promise<{ status: number; body: T; headers: Headers }> => {
    const res = await app.request(path, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
    const body = (await res.json().catch(() => null)) as T;
    return { status: res.status, body, headers: res.headers };
  };

  try {
    // 1. Keepalive
    await check("POST /api/keepalive returns 204 without permissive CORS", async () => {
      const res = await app.request("/api/keepalive", { method: "POST" });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
    });

    // 2. Missing project auto-pruning (GET /api/projects & GET /api/files)
    await check("Auto-prunes manually deleted project directories on GET /api/projects", async () => {
      const created = await reqJson<{ project: ProjectRecord }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "ghost-list" }),
      });
      assert.equal(created.status, 201);
      const sess = store.createSession(created.body.project.id, null);
      store.appendEvent(sess.id, "user_prompt", { text: "stale event" });

      // Remove directory directly from disk
      await rm(join(projectsRoot, "ghost-list"), { recursive: true, force: true });

      const listed = await reqJson<{ projects: ProjectRecord[] }>("/api/projects");
      assert.equal(listed.status, 200);
      assert.ok(!listed.body.projects.some((p) => p.name === "ghost-list"));
      assert.equal(store.getProjectById(created.body.project.id), null);
      assert.equal(store.getSessionById(sess.id), null);
    });

    await check("GET /api/files returns 404 (not 500) and prunes missing project row", async () => {
      const created = await reqJson<{ project: ProjectRecord }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "ghost-files" }),
      });
      assert.equal(created.status, 201);
      await rm(join(projectsRoot, "ghost-files"), { recursive: true, force: true });

      const filesRes = await reqJson<{ error: string }>(`/api/files?projectId=${created.body.project.id}`);
      assert.equal(filesRes.status, 404);
      assert.equal(store.getProjectById(created.body.project.id), null);
    });

    // 3. Project archive .tar.gz generation & secret/cache exclusion
    await check("GET /api/projects/:name/archive streams .tar.gz excluding node_modules, .next, dist, .venv, and .env*", async () => {
      const proj = await reqJson<{ project: ProjectRecord }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "archive-demo" }),
      });
      assert.equal(proj.status, 201);
      const root = join(projectsRoot, "archive-demo");

      await mkdir(join(root, "src"), { recursive: true });
      await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
      await mkdir(join(root, "sub", "node_modules", "dep"), { recursive: true });
      await mkdir(join(root, ".next", "cache"), { recursive: true });
      await mkdir(join(root, "dist"), { recursive: true });
      await mkdir(join(root, ".venv", "lib"), { recursive: true });
      await mkdir(join(root, "sub"), { recursive: true });

      await writeFile(join(root, "src", "index.ts"), "export const ok = true;\n", "utf8");
      await writeFile(join(root, "README.md"), "# Archive Demo\n", "utf8");
      await writeFile(join(root, "node_modules", "pkg", "index.js"), "module.exports = {};\n", "utf8");
      await writeFile(join(root, "sub", "node_modules", "dep", "x.js"), "1;\n", "utf8");
      await writeFile(join(root, ".next", "cache", "c.json"), "{}\n", "utf8");
      await writeFile(join(root, "dist", "bundle.js"), "console.log(1);\n", "utf8");
      await writeFile(join(root, ".venv", "lib", "site.py"), "x=1\n", "utf8");
      await writeFile(join(root, ".env"), "SECRET=topsecret\n", "utf8");
      await writeFile(join(root, ".env.local"), "LOCAL_SECRET=abc\n", "utf8");
      await writeFile(join(root, "sub", ".env.production"), "PROD_SECRET=xyz\n", "utf8");

      const archiveRes = await app.request("/api/projects/archive-demo/archive");
      assert.equal(archiveRes.status, 200);
      assert.ok(archiveRes.headers.get("content-type")?.includes("application/gzip"));
      assert.ok(archiveRes.headers.get("content-disposition")?.includes("archive-demo.tar.gz"));

      const gzBytes = new Uint8Array(await archiveRes.arrayBuffer());
      const entries = await listTarEntries(gzBytes, sandbox);
      assert.ok(entries.some((e) => e.endsWith("archive-demo/src/index.ts")), "src/index.ts missing");
      assert.ok(entries.some((e) => e.endsWith("archive-demo/README.md")), "README.md missing");

      for (const forbidden of ["node_modules", ".next", "dist/", ".venv", ".env"]) {
        assert.ok(
          !entries.some((e) => e.includes(forbidden)),
          `Forbidden entry '${forbidden}' leaked into archive: ${JSON.stringify(entries)}`
        );
      }
    });

    // 4. Jailed project delete
    await check("DELETE /api/projects/:name rejects traversal and symlinked project dirs", async () => {
      const trav1 = await reqJson("/api/projects/..%2Foutside", { method: "DELETE" });
      assert.equal(trav1.status, 400);

      const trav2 = await reqJson("/api/projects/bad%5Cname", { method: "DELETE" });
      assert.equal(trav2.status, 400);

      const symLinkPath = join(projectsRoot, "symlink-proj");
      await symlink(outsideDir, symLinkPath);
      const symRes = await reqJson("/api/projects/symlink-proj", { method: "DELETE" });
      assert.equal(symRes.status, 403);
      assert.ok(existsSync(join(outsideDir, "secret.md")), "outside dir must remain untouched");
      await rm(symLinkPath, { force: true });

      const missing = await reqJson("/api/projects/no-such-project", { method: "DELETE" });
      assert.equal(missing.status, 404);
    });

    await check("DELETE /api/projects/:name stops processes, removes dir, shadow repo, DB rows, and preview errors", async () => {
      const proj = await reqJson<{ project: ProjectRecord }>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "doomed-proj" }),
      });
      assert.equal(proj.status, 201);
      const projId = proj.body.project.id;
      const projDir = join(projectsRoot, "doomed-proj");
      await writeFile(join(projDir, "app.ts"), "export const a = 1;\n", "utf8");

      const sess = store.createSession(projId, null);
      store.appendEvent(sess.id, "user_prompt", { text: "hi" });
      await checkpoints.createCheckpoint({
        sessionId: sess.id,
        projectId: projId,
        projectName: "doomed-proj",
        projectPath: projDir,
        promptPreview: "init",
      });
      const shadowRepoPath = join(checkpointsDir, "doomed-proj.git");
      assert.ok(existsSync(shadowRepoPath), "shadow repo should exist before delete");

      const started = await reqJson<{ process: { id: string } }>("/api/processes/start", {
        method: "POST",
        body: JSON.stringify({ project: "doomed-proj", command: "sleep 30", label: "sleeper" }),
      });
      assert.equal(started.status, 201);

      previewErrors.record("doomed-proj", { kind: "error", message: "boom" });
      assert.equal(previewErrors.list("doomed-proj").length, 1);

      const delRes = await reqJson<{ ok: boolean; deleted: string; stoppedProcesses: number }>(
        "/api/projects/doomed-proj",
        { method: "DELETE" }
      );
      assert.equal(delRes.status, 200);
      assert.equal(delRes.body.ok, true);
      assert.equal(delRes.body.deleted, "doomed-proj");
      assert.equal(delRes.body.stoppedProcesses, 1);

      assert.equal(existsSync(projDir), false, "project dir should be deleted");
      assert.equal(existsSync(shadowRepoPath), false, "shadow git repo should be deleted");
      assert.equal(store.getProjectById(projId), null, "project DB row should be deleted");
      assert.equal(store.getSessionById(sess.id), null, "session DB row should be deleted");
      assert.equal(previewErrors.list("doomed-proj").length, 0, "preview errors should be cleared");
    });

    // 5. Skills CRUD + traversal/symlink rejection
    await check("Skills CRUD works and rejects traversal / symlink escapes", async () => {
      await reqJson("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "skills-demo" }),
      });

      const content1 = "---\nname: lint-helper\ndescription: Run focused lint checks\n---\n\n# Lint Helper\n";
      const putRes = await reqJson<{ ok: true; skill: SkillFileRecord }>("/api/config/skills", {
        method: "PUT",
        body: JSON.stringify({ project: "skills-demo", name: "lint-helper", content: content1 }),
      });
      assert.equal(putRes.status, 200);
      assert.equal(putRes.body.skill.path, ".agent/skills/lint-helper/SKILL.md");
      assert.equal(putRes.body.skill.description, "Run focused lint checks");

      const listRes = await reqJson<{ skills: SkillFileRecord[] }>("/api/config/skills?project=skills-demo");
      assert.equal(listRes.status, 200);
      assert.equal(listRes.body.skills.length, 1);
      assert.equal(listRes.body.skills[0]?.content, content1);

      // Update
      const content2 = `${content1}\nAlways run bun run typecheck.\n`;
      const updateRes = await reqJson<{ ok: true; skill: SkillFileRecord }>("/api/config/skills", {
        method: "PUT",
        body: JSON.stringify({ project: "skills-demo", name: "lint-helper", content: content2 }),
      });
      assert.equal(updateRes.status, 200);
      assert.equal(updateRes.body.skill.content, content2);

      // Reject traversal names
      for (const bad of ["../escape", "nested/skill", "bad\\name", ".."]) {
        const badPut = await reqJson("/api/config/skills", {
          method: "PUT",
          body: JSON.stringify({ project: "skills-demo", name: bad, content: "x" }),
        });
        assert.equal(badPut.status, 403, `Expected 403 for skill name '${bad}', got ${badPut.status}`);

        const badDel = await reqJson(
          `/api/config/skills?project=skills-demo&name=${encodeURIComponent(bad)}`,
          { method: "DELETE" }
        );
        assert.equal(badDel.status, 403, `Expected 403 deleting '${bad}', got ${badDel.status}`);
      }

      // Reject symlinked skill directory
      const symSkillDir = join(projectsRoot, "skills-demo", ".agent", "skills", "sym-skill");
      await symlink(outsideDir, symSkillDir);
      const symWrite = await reqJson("/api/config/skills", {
        method: "PUT",
        body: JSON.stringify({ project: "skills-demo", name: "sym-skill", content: "nope" }),
      });
      assert.equal(symWrite.status, 403);
      await rm(symSkillDir, { force: true });

      // Delete
      const delRes = await reqJson<{ ok: true; deleted: true }>(
        "/api/config/skills?project=skills-demo&name=lint-helper",
        { method: "DELETE" }
      );
      assert.equal(delRes.status, 200);
      assert.equal(delRes.body.deleted, true);

      const delMissing = await reqJson(
        "/api/config/skills?project=skills-demo&name=lint-helper",
        { method: "DELETE" }
      );
      assert.equal(delMissing.status, 404);
    });

    // 6. Artifacts listing + jailed content read
    await check("Artifacts API lists md/mermaid safely and blocks non-artifacts, symlinks, and traversal", async () => {
      await reqJson("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: "art-demo" }),
      });
      const root = join(projectsRoot, "art-demo");
      await mkdir(join(root, ".agent", "artifacts"), { recursive: true });
      await mkdir(join(root, "docs"), { recursive: true });
      await mkdir(join(root, "src"), { recursive: true });

      await writeFile(join(root, ".agent", "artifacts", "plan.md"), "# Plan\n\n```mermaid\nflowchart TD\nA[Start] --> B[Done]\n```\n", "utf8");
      await writeFile(join(root, ".agent", "artifacts", "arch.mmd"), "graph LR\nClient --> Bridge\n", "utf8");
      await writeFile(join(root, "docs", "guide.md"), "# Guide\n", "utf8");
      await writeFile(join(root, "README.md"), "# Root\n", "utf8");
      await writeFile(join(root, "src", "app.ts"), "export const secret = 42;\n", "utf8");
      await writeFile(join(root, ".env"), "API_KEY=hidden\n", "utf8");
      await symlink(join(outsideDir, "secret.md"), join(root, ".agent", "artifacts", "escape.md"));

      const listRes = await reqJson<{ artifacts: ArtifactRecord[] }>("/api/artifacts?project=art-demo");
      assert.equal(listRes.status, 200);
      const paths = listRes.body.artifacts.map((a) => a.path);
      assert.ok(paths.includes(".agent/artifacts/plan.md"));
      assert.ok(paths.includes(".agent/artifacts/arch.mmd"));
      assert.ok(paths.includes("docs/guide.md"));
      assert.ok(paths.includes("README.md"));
      assert.ok(!paths.includes("src/app.ts"));
      assert.ok(!paths.includes(".env"));
      assert.ok(!paths.some((p) => p.includes("escape.md")));

      const mmdRes = await reqJson<ArtifactContentResponse>(
        "/api/artifacts/content?project=art-demo&path=.agent/artifacts/arch.mmd"
      );
      assert.equal(mmdRes.status, 200);
      assert.equal(mmdRes.body.kind, "mermaid");
      assert.ok(mmdRes.body.content.includes("Client --> Bridge"));

      const nonArt = await reqJson("/api/artifacts/content?project=art-demo&path=.env");
      assert.equal(nonArt.status, 403);

      const nonMd = await reqJson("/api/artifacts/content?project=art-demo&path=src/app.ts");
      assert.equal(nonMd.status, 403);

      const symRead = await reqJson(
        "/api/artifacts/content?project=art-demo&path=.agent/artifacts/escape.md"
      );
      assert.equal(symRead.status, 403);

      const travRead = await reqJson(
        "/api/artifacts/content?project=art-demo&path=../../../etc/passwd"
      );
      assert.equal(travRead.status, 403);
    });

    // 7. Preview runtime error capture
    await check("Preview capture.js & /api/preview/errors CORS, validation, redaction, ring buffer cap & clear", async () => {
      const jsRes = await app.request("/api/preview/capture.js?project=err-demo");
      assert.equal(jsRes.status, 200);
      assert.ok(jsRes.headers.get("content-type")?.includes("application/javascript"));
      assert.equal(jsRes.headers.get("access-control-allow-origin"), "*");
      const jsText = await jsRes.text();
      assert.ok(jsText.includes("unhandledrejection"));
      assert.ok(jsText.includes("window.fetch"));
      assert.ok(jsText.includes("err-demo"));

      const optRes = await app.request("/api/preview/errors", { method: "OPTIONS" });
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get("access-control-allow-origin"), "*");

      // Non-preview routes must NOT expose permissive CORS
      const healthRes = await app.request("/api/health");
      assert.equal(healthRes.headers.get("access-control-allow-origin"), null);

      const badRes = await reqJson("/api/preview/errors?project=err-demo", {
        method: "POST",
        body: JSON.stringify({ kind: "bogus", message: "" }),
      });
      assert.equal(badRes.status, 400);

      // Post 30 errors to verify ring-buffer cap at 25 and redaction
      for (let i = 1; i <= 30; i++) {
        const postRes = await reqJson<{ ok: true; error: PreviewErrorRecord }>(
          "/api/preview/errors?project=err-demo",
          {
            method: "POST",
            body: JSON.stringify({
              kind: i % 3 === 0 ? "fetch" : i % 2 === 0 ? "unhandledrejection" : "error",
              message: `Err #${i} Bearer supersecret123 user@example.invalid`,
              stack: `at fn${i} (app.ts:${i}:1)`,
              url: `http://localhost:5173/page-${i}`,
              status: i % 3 === 0 ? 500 : undefined,
            }),
          }
        );
        assert.equal(postRes.status, 201);
        assert.equal(postRes.headers.get("access-control-allow-origin"), "*");
      }

      const listRes = await reqJson<{ project: string; errors: PreviewErrorRecord[]; count: number }>(
        "/api/preview/errors?project=err-demo"
      );
      assert.equal(listRes.status, 200);
      assert.equal(listRes.headers.get("access-control-allow-origin"), "*");
      assert.equal(listRes.body.count, MAX_PREVIEW_ERRORS_PER_PROJECT);
      assert.equal(listRes.body.errors.length, 25);
      assert.ok(listRes.body.errors[0]?.message.startsWith("Err #30"));
      assert.ok(listRes.body.errors[24]?.message.startsWith("Err #6"));
      assert.ok(!listRes.body.errors[0]?.message.includes("supersecret123"), "Bearer token leaked");
      assert.ok(!listRes.body.errors[0]?.message.includes("user@example.invalid"), "Email leaked");

      const clearRes = await reqJson<{ ok: true; cleared: number }>(
        "/api/preview/errors?project=err-demo",
        { method: "DELETE" }
      );
      assert.equal(clearRes.status, 200);
      assert.equal(clearRes.body.cleared, 25);

      const afterClear = await reqJson<{ count: number }>("/api/preview/errors?project=err-demo");
      assert.equal(afterClear.body.count, 0);
    });

    // 8. Live smoke check against running bridge on BRIDGE_URL
    await check("Live bridge exposes v1.1 keepalive (204) and capture.js (200 + CORS)", async () => {
      const kaRes = await fetch(`${BASE_URL}/api/keepalive`, { method: "POST" });
      assert.equal(kaRes.status, 204);

      const capRes = await fetch(`${BASE_URL}/api/preview/capture.js?project=smoke`);
      assert.equal(capRes.status, 200);
      assert.equal(capRes.headers.get("access-control-allow-origin"), "*");
    });
  } finally {
    await authFlow.shutdown();
    await processes.shutdown();
    await sessions.shutdown();
    store.close();
    await rm(sandbox, { recursive: true, force: true });
  }

  console.log(`\nv1.1 Suite: ${passed} / ${passed} checks passed`);
}

main().catch((err) => {
  console.error("v1.1 Suite FAILED:", err);
  process.exit(1);
});
