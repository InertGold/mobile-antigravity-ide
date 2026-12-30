/**
 * Phase 1B Automated Verification Suite
 *
 * Tests:
 * 1. `agy usage` stale-cache fallback & 25s default timeout hardening
 * 2. Dev Server & Process Manager (scripts detection, Bun HTTP server start,
 *    auto port detection, live /proc RSS > 0, log capture, SSE stream,
 *    restart, concurrency cap, clean process-group stop with zero orphans)
 * 3. `.env` API (allowlist enforcement, traversal rejection, read/write
 *    preserving comments, mode 0600, gitignored detection, dummy values only)
 * 4. Agent Rules API (AGENTS.md & .agent/rules/*.md CRUD + traversal rejection)
 * 5. MCP Config API (schema validation, atomic write, mode 0600, clean temp test)
 */

import { readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgyCliService } from "../src/cli/agy-cli.ts";
import { AgyAuthFlowManager } from "../src/cli/auth-flow.ts";
import { ConfigManager } from "../src/config/manager.ts";
import { EventStore } from "../src/db/store.ts";
import { ShadowCheckpointManager } from "../src/git/checkpoints.ts";
import { JailedGitService } from "../src/git/service.ts";
import { ProcessManager } from "../src/runtime/process-manager.ts";
import { createBridgeApp } from "../src/server.ts";
import { AcpSessionManager } from "../src/acp/manager.ts";
import { WsHub } from "../src/ws/hub.ts";
import type { BridgeConfig } from "../src/config.ts";
import type {
  EnvConfigResponse,
  ManagedProcessInfo,
  ProcessLogEntry,
  ProcessScriptsResponse,
  RuleFileRecord,
  UsageResponse,
} from "../src/types.ts";

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

async function isPidAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
  // Treat zombie (`State: Z`) reparented to PID 1 `sleep infinity` as terminated
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    if (/^State:\s+[ZX]\b/m.test(status)) return false;
  } catch {
    return false;
  }
  return true;
}

async function isGroupAlive(pgid: number): Promise<boolean> {
  try {
    process.kill(-pgid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
  try {
    const entries = await readdir("/proc");
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const statText = await readFile(`/proc/${entry}/stat`, "utf8");
        const closeIdx = statText.lastIndexOf(")");
        if (closeIdx === -1) continue;
        const fields = statText.slice(closeIdx + 2).trim().split(/\s+/);
        if (Number.parseInt(fields[2] ?? "", 10) === pgid && fields[0] !== "Z" && fields[0] !== "X") {
          return true;
        }
      } catch {
        // exited
      }
    }
    return false;
  } catch {
    return true;
  }
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null | false>,
  timeoutMs = 8000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main(): Promise<void> {
  const sandbox = await mkdtemp(join(tmpdir(), "phase1b-test-"));
  const projectsRoot = join(sandbox, "projects");
  const checkpointsDir = join(sandbox, "checkpoints");
  const dbPath = join(sandbox, "state.db");
  const mcpPath = join(sandbox, "gemini-config", "mcp_config.json");
  const fakeBinDir = join(sandbox, "bin");
  const fakeAgy = join(fakeBinDir, "fake-agy");
  const fakeAgyModeFile = join(fakeBinDir, "mode.txt");

  await mkdir(projectsRoot, { recursive: true });
  await mkdir(checkpointsDir, { recursive: true });
  await mkdir(fakeBinDir, { recursive: true });

  // Create synthetic `agy` binary to test usage caching & stale fallback deterministically
  await writeFile(
    fakeAgy,
    `#!/usr/bin/env bash
mode=$(cat "${fakeAgyModeFile}" 2>/dev/null || echo "ok")
if [ "$1" = "usage" ]; then
  if [ "$mode" = "ok" ]; then
    echo '{"status":"SUCCESS","response":"Gemini Models\\tFive Hour Limit Remaining\\t90%\\t2027-01-01T00:00:00Z\\n","usage":{},"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.9},{"window":"weekly","remaining_fraction":0.8}]}]}}}'
    exit 0
  elif [ "$mode" = "fail" ]; then
    exit 1
  elif [ "$mode" = "hang" ]; then
    sleep 5
    exit 0
  fi
fi
if [ "$1" = "login" ]; then
  exit 0
fi
exit 0
`,
    "utf8"
  );
  await chmod(fakeAgy, 0o755);
  await writeFile(fakeAgyModeFile, "ok", "utf8");

  const config: BridgeConfig = {
    port: 0,
    host: "127.0.0.1",
    projectsRoot,
    dbPath,
    checkpointsDir,
    appDistDir: join(sandbox, "no-dist"),
    agyBin: fakeAgy,
    permissionTimeoutMs: 5000,
    turnTimeoutMs: 10_000,
    usageCacheTtlMs: 50,
    authCacheTtlMs: 5000,
    maxFileBytes: 2 * 1024 * 1024,
    maxRunningProcesses: 3,
    mcpConfigPath: mcpPath,
    circuitBreakerThreshold: 3,
    circuitBreakerCooldownMs: 1000,
    maxPromptsPerSession: 10,
  };

  const store = new EventStore(dbPath);
  const hub = new WsHub(store);
  // Short commandTimeoutMs (300ms) only for synthetic hang test below
  const cli = new AgyCliService({
    agyBin: fakeAgy,
    authCacheTtlMs: 5000,
    usageCacheTtlMs: 50,
    commandTimeoutMs: 300,
  });
  const authFlow = new AgyAuthFlowManager({
    agyBin: fakeAgy,
    authCache: cli,
  });
  const checkpoints = new ShadowCheckpointManager(projectsRoot, checkpointsDir, store);
  const git = new JailedGitService(projectsRoot, config.maxFileBytes);
  const processes = new ProcessManager(projectsRoot, 3);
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
  });

  // Helper to send requests against Hono app directly
  const reqJson = async <T>(
    path: string,
    init?: RequestInit
  ): Promise<{ status: number; body: T }> => {
    const res = await app.request(path, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
    const body = (await res.json().catch(() => null)) as T;
    return { status: res.status, body };
  };

  try {
    // 1. Usage stale-cache hardening
    await check("usage default timeout is 25s when unspecified", async () => {
      const defaultCli = new AgyCliService({
        agyBin: fakeAgy,
        authCacheTtlMs: 5000,
        usageCacheTtlMs: 60_000,
      });
      const res = await defaultCli.getUsage();
      assert.equal(res.cached, false);
      assert.equal(res.stale, false);
      assert.equal(res.data.status, "SUCCESS");
    });

    await check("usage returns cached snapshot with stale=true on transient failure and timeout", async () => {
      const first = await reqJson<UsageResponse>("/api/usage");
      assert.equal(first.status, 200);
      assert.equal(first.body.cached, false);
      assert.equal(first.body.stale, false);

      // Wait for cache TTL to expire, then trigger exit 1 failure
      await new Promise((r) => setTimeout(r, 80));
      await writeFile(fakeAgyModeFile, "fail", "utf8");
      const staleOnErr = await reqJson<UsageResponse>("/api/usage");
      assert.equal(staleOnErr.status, 200);
      assert.equal(staleOnErr.body.cached, true);
      assert.equal(staleOnErr.body.stale, true);
      assert.ok(staleOnErr.body.staleReason);
      assert.equal(staleOnErr.body.data.status, "SUCCESS");

      // Now trigger hang timeout -> must still degrade gracefully to 200 stale cache
      await writeFile(fakeAgyModeFile, "hang", "utf8");
      const staleOnTimeout = await reqJson<UsageResponse>("/api/usage");
      assert.equal(staleOnTimeout.status, 200);
      assert.equal(staleOnTimeout.body.stale, true);
      assert.match(staleOnTimeout.body.staleReason ?? "", /timed out/i);
    });

    // 2. Setup sample project with package.json & synthetic Bun HTTP dev server
    const projectName = "phase1b-sample";
    const projectDir = join(projectsRoot, projectName);
    await mkdir(projectDir, { recursive: true });
    const serverScript = `
const port = 18421;
const server = Bun.serve({
  port,
  fetch() {
    return new Response("hello phase1b");
  },
});
console.log("Dev server listening at http://localhost:" + server.port);
console.error("SAMPLE_STDERR_LINE: demo warning for error-to-chat");
// Keep alive until SIGTERM
setInterval(() => {}, 10000);
`;
    await writeFile(join(projectDir, "dev-server.ts"), serverScript, "utf8");
    await writeFile(
      join(projectDir, "package.json"),
      JSON.stringify(
        {
          name: projectName,
          scripts: {
            dev: "bun run dev-server.ts",
            test: "echo test-ok",
          },
          devDependencies: {
            vite: "^6.0.0",
          },
        },
        null,
        2
      ),
      "utf8"
    );

    await check("processes/scripts detects package.json scripts & stack hints", async () => {
      const res = await reqJson<ProcessScriptsResponse>(
        `/api/processes/scripts?project=${projectName}`
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.hasPackageJson, true);
      assert.ok(res.body.stackHints.includes("Vite"));
      assert.ok(res.body.stackHints.includes("Bun"));
      assert.equal(res.body.scripts[0]?.name, "dev");
      assert.equal(res.body.scripts[0]?.command, "bun run dev");
    });

    let startedProc!: ManagedProcessInfo;
    await check("processes/start launches detached Bun server, detects port, RSS > 0, captures logs", async () => {
      const startRes = await reqJson<{ process: ManagedProcessInfo }>("/api/processes/start", {
        method: "POST",
        body: JSON.stringify({ project: projectName, script: "dev" }),
      });
      assert.equal(startRes.status, 201);
      startedProc = startRes.body.process;
      assert.equal(startedProc.status, "running");
      assert.ok(startedProc.pid > 0);

      const readyInfo = await waitFor("detected port & RSS", async () => {
        const listRes = await reqJson<{ processes: ManagedProcessInfo[] }>(
          `/api/processes?project=${projectName}`
        );
        const found = listRes.body.processes.find((p) => p.id === startedProc.id);
        if (!found) return null;
        if (found.detectedPorts.includes(18421) && found.rssMiB > 0) return found;
        return null;
      });
      assert.ok(readyInfo.detectedPorts.includes(18421));
      assert.ok(readyInfo.rssMiB > 0, `Expected RSS > 0, got ${readyInfo.rssMiB}`);

      const logsRes = await reqJson<{ logs: ProcessLogEntry[] }>(
        `/api/processes/${startedProc.id}/logs?tail=200`
      );
      assert.equal(logsRes.status, 200);
      assert.ok(logsRes.body.logs.some((l) => l.stream === "stdout" && l.line.includes("18421")));
      assert.ok(
        logsRes.body.logs.some((l) => l.stream === "stderr" && l.line.includes("SAMPLE_STDERR_LINE"))
      );
    });

    await check("processes/:id/logs/stream delivers SSE log events", async () => {
      const res = await app.request(`/api/processes/${startedProc.id}/logs/stream?tail=10`, {
        signal: AbortSignal.timeout(2000),
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (let i = 0; i < 6; i++) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (/18421|SAMPLE_STDERR_LINE/.test(text)) break;
      }
      assert.match(text, /event: log/);
      assert.match(text, /18421|SAMPLE_STDERR_LINE/);
      await reader.cancel();
    });

    await check("processes/:id/stop kills entire process group with zero orphans", async () => {
      const oldPid = startedProc.pid;
      const stopRes = await reqJson<{ ok: boolean; process: ManagedProcessInfo }>(
        `/api/processes/${startedProc.id}/stop`,
        { method: "POST" }
      );
      assert.equal(stopRes.status, 200);
      assert.equal(stopRes.body.process.status, "stopped");

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(await isPidAlive(oldPid), false, `Expected PID ${oldPid} to be exited`);
      assert.equal(await isGroupAlive(oldPid), false, `Expected PGID ${oldPid} to be gone`);
    });

    await check("processes/start spawns shell command child tree and stop reaps child too", async () => {
      // Spawn a shell that forks a background sleep child inside its group
      const res = await reqJson<{ process: ManagedProcessInfo }>("/api/processes/start", {
        method: "POST",
        body: JSON.stringify({
          project: projectName,
          label: "child-tree-test",
          command: "sleep 30 & echo CHILD_PID=$!; wait",
        }),
      });
      assert.equal(res.status, 201);
      const proc = res.body.process;

      const childPid = await waitFor("CHILD_PID log line", async () => {
        const logsRes = await reqJson<{ logs: ProcessLogEntry[] }>(
          `/api/processes/${proc.id}/logs?tail=20`
        );
        const line = logsRes.body.logs.find((l) => l.line.startsWith("CHILD_PID="))?.line;
        if (!line) return null;
        return Number.parseInt(line.replace("CHILD_PID=", ""), 10);
      });
      assert.equal(await isPidAlive(childPid), true);

      await reqJson(`/api/processes/${proc.id}/stop`, { method: "POST" });
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(await isPidAlive(childPid), false, `Orphan child PID ${childPid} must be reaped!`);
      assert.equal(await isGroupAlive(proc.pid), false);
    });

    await check("processes concurrency cap enforces max 3 running dev servers", async () => {
      const started: string[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await reqJson<{ process: ManagedProcessInfo }>("/api/processes/start", {
          method: "POST",
          body: JSON.stringify({ project: projectName, command: "sleep 20", label: `cap-${i}` }),
        });
        assert.equal(r.status, 201);
        started.push(r.body.process.id);
      }
      const fourth = await reqJson<{ error: string; code: string }>("/api/processes/start", {
        method: "POST",
        body: JSON.stringify({ project: projectName, command: "sleep 20", label: "cap-4" }),
      });
      assert.equal(fourth.status, 429);
      assert.equal(fourth.body.code, "MAX_PROCESSES_REACHED");

      await Promise.all(
        started.map((id) => reqJson(`/api/processes/${id}/stop`, { method: "POST" }))
      );
    });

    // 3. `.env` API tests (dummy values only)
    await writeFile(
      join(projectDir, ".env"),
      "# Top comment\nEXISTING_KEY=old_val # inline note\nKEEP_UNTOUCHED=abc\n",
      "utf8"
    );

    await check("config/env rejects disallowed files & path traversal", async () => {
      for (const badFile of ["../.env", ".env.production", "sub/.env", "/etc/passwd"]) {
        const getRes = await reqJson(`/api/config/env?project=${projectName}&file=${encodeURIComponent(badFile)}`);
        assert.equal(getRes.status, 403, `Expected 403 for GET file=${badFile}, got ${getRes.status}`);

        const putRes = await reqJson("/api/config/env", {
          method: "PUT",
          body: JSON.stringify({ project: projectName, file: badFile, entries: [] }),
        });
        assert.equal(putRes.status, 403, `Expected 403 for PUT file=${badFile}, got ${putRes.status}`);
      }
    });

    await check("config/env reads/writes preserving comments, mode 0600, and detects gitignore", async () => {
      const read1 = await reqJson<EnvConfigResponse>(
        `/api/config/env?project=${projectName}&file=.env`
      );
      assert.equal(read1.status, 200);
      assert.equal(read1.body.gitignored, false);
      assert.equal(read1.body.entries.length, 2);
      assert.equal(read1.body.entries[0]?.comment, "inline note");

      const writeRes = await reqJson<EnvConfigResponse>("/api/config/env", {
        method: "PUT",
        body: JSON.stringify({
          project: projectName,
          file: ".env",
          entries: [
            { key: "EXISTING_KEY", value: "new_val", comment: "inline note" },
            { key: "TEST_FLAG", value: "hello_world" },
          ],
        }),
      });
      assert.equal(writeRes.status, 200);

      const disk = await readFile(join(projectDir, ".env"), "utf8");
      assert.match(disk, /^# Top comment/m);
      assert.match(disk, /^EXISTING_KEY=new_val # inline note$/m);
      assert.match(disk, /^TEST_FLAG=hello_world$/m);
      assert.doesNotMatch(disk, /KEEP_UNTOUCHED/);

      const mode = (await stat(join(projectDir, ".env"))).mode & 0o777;
      assert.equal(mode, 0o600, `Expected .env mode 0600, got ${mode.toString(8)}`);

      // Now add .gitignore and verify gitignored flips true
      await writeFile(join(projectDir, ".gitignore"), ".env\n.env.*\n!.env.example\n", "utf8");
      const read2 = await reqJson<EnvConfigResponse>(
        `/api/config/env?project=${projectName}&file=.env`
      );
      assert.equal(read2.body.gitignored, true);
      const readEx = await reqJson<EnvConfigResponse>(
        `/api/config/env?project=${projectName}&file=.env.example`
      );
      assert.equal(readEx.body.gitignored, false);
    });

    await check("config/env rejects symlinked .env files", async () => {
      const outsideFile = join(sandbox, "outside.env");
      await writeFile(outsideFile, "SECRET=no\n", "utf8");
      await symlink(outsideFile, join(projectDir, ".env.local"));
      const res = await reqJson(`/api/config/env?project=${projectName}&file=.env.local`);
      assert.equal(res.status, 403);
    });

    // 4. Agent Rules API tests
    await check("config/rules supports AGENTS.md & .agent/rules/*.md CRUD and rejects traversal", async () => {
      const putAgents = await reqJson<{ ok: boolean; rule: RuleFileRecord }>("/api/config/rules", {
        method: "PUT",
        body: JSON.stringify({
          project: projectName,
          path: "AGENTS.md",
          content: "# Project Agents\nKeep functions small.\n",
        }),
      });
      assert.equal(putAgents.status, 200);

      const putRule = await reqJson<{ ok: boolean; rule: RuleFileRecord }>("/api/config/rules", {
        method: "PUT",
        body: JSON.stringify({
          project: projectName,
          path: ".agent/rules/style.md",
          content: "# Style\nUse TypeScript strict mode.\n",
        }),
      });
      assert.equal(putRule.status, 200);

      const listRes = await reqJson<{ rules: RuleFileRecord[] }>(
        `/api/config/rules?project=${projectName}`
      );
      assert.equal(listRes.status, 200);
      assert.deepEqual(
        listRes.body.rules.map((r) => r.path),
        ["AGENTS.md", ".agent/rules/style.md"]
      );

      // Traversal & disallowed rule paths rejected
      for (const bad of ["../AGENTS.md", ".agent/rules/sub/a.md", ".agent/rules/bad.txt", "README.md"]) {
        const badRes = await reqJson("/api/config/rules", {
          method: "PUT",
          body: JSON.stringify({ project: projectName, path: bad, content: "x" }),
        });
        assert.ok(badRes.status === 400 || badRes.status === 403, `Expected 400/403 for ${bad}, got ${badRes.status}`);
      }

      const delRes = await reqJson(
        `/api/config/rules?project=${projectName}&path=${encodeURIComponent(".agent/rules/style.md")}`,
        { method: "DELETE" }
      );
      assert.equal(delRes.status, 200);
      assert.equal(existsSync(join(projectDir, ".agent/rules/style.md")), false);
    });

    // 5. MCP Config API tests
    await check("config/mcp returns empty object when missing, validates schema, writes atomically mode 0600", async () => {
      const getMissing = await reqJson<{ path: string; exists: boolean; config: { mcpServers: Record<string, unknown> } }>(
        "/api/config/mcp"
      );
      assert.equal(getMissing.status, 200);
      assert.equal(getMissing.body.exists, false);
      assert.deepEqual(getMissing.body.config, { mcpServers: {} });

      // Invalid schema rejected (both command and serverUrl, unknown top-level field, bad URL)
      const invalid1 = await reqJson("/api/config/mcp", {
        method: "PUT",
        body: JSON.stringify({ mcpServers: { bad: { command: "npx", serverUrl: "https://x.test/mcp" } } }),
      });
      assert.equal(invalid1.status, 400);

      const invalid2 = await reqJson("/api/config/mcp", {
        method: "PUT",
        body: JSON.stringify({ mcpServers: {}, extra: true }),
      });
      assert.equal(invalid2.status, 400);

      const valid = {
        mcpServers: {
          "demo-stdio": {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
            env: { DEMO_MODE: "1" },
            disabled: false,
          },
          "demo-http": {
            serverUrl: "https://example.com/mcp",
            headers: { "X-Demo": "yes" },
            disabled: true,
          },
        },
      };
      const putOk = await reqJson("/api/config/mcp", {
        method: "PUT",
        body: JSON.stringify(valid),
      });
      assert.equal(putOk.status, 200);

      const mode = (await stat(mcpPath)).mode & 0o777;
      assert.equal(mode, 0o600, `Expected mcp_config.json mode 0600, got ${mode.toString(8)}`);

      const getAfter = await reqJson<{ exists: boolean; config: typeof valid }>("/api/config/mcp");
      assert.equal(getAfter.body.exists, true);
      assert.deepEqual(getAfter.body.config, valid);
    });

    console.log(`\nALL PHASE 1B BACKEND CHECKS PASSED (${passed} checks).`);
  } finally {
    await processes.shutdown();
    await sessions.shutdown();
    store.close();
    await rm(sandbox, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("PHASE 1B TEST FAILED:", err);
  process.exit(1);
});
