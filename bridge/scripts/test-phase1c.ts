/**
 * Phase 1C Automated Verification Suite
 *
 * Tests:
 * 1. Pure auth-flow URL extraction, verification detection & message sanitization
 * 2. End-to-end AgyAuthFlowManager & REST API integration using a harmless fake CLI script:
 *    - Happy path (split-chunk OAuth URL extraction -> callback URL submit -> authenticated + usage cache invalidated)
 *    - Gate 1 Account Verification path (`Account verification is required` + `accounts.google.com/v3/signin/continue?...`)
 *    - Error sanitization (no leaked auth codes, callback URLs, Bearer tokens, or emails)
 *    - Cancel & single-flight replacement with zombie-aware child process-group reaping
 *    - TTL expiry auto-reaping & shutdown reaping
 *    - Input validation (400 empty code, 409 unknown loginId)
 *    - Console log leak audit (zero fake codes or fake emails logged)
 * 3. Live `GET /api/auth/status` + `GET /api/health` + intact `~/.gemini` check against running bridge
 */

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpSessionManager } from "../src/acp/manager.ts";
import { AgyCliService } from "../src/cli/agy-cli.ts";
import {
  AgyAuthFlowManager,
  extractOAuthUrl,
  extractVerificationDetails,
  sanitizeAuthMessage,
} from "../src/cli/auth-flow.ts";
import type { BridgeConfig } from "../src/config.ts";
import { ConfigManager } from "../src/config/manager.ts";
import { EventStore } from "../src/db/store.ts";
import { ShadowCheckpointManager } from "../src/git/checkpoints.ts";
import { JailedGitService } from "../src/git/service.ts";
import { ProcessManager } from "../src/runtime/process-manager.ts";
import { createBridgeApp } from "../src/server.ts";
import type { AuthStatusResponse, AuthSubmitResponse } from "../src/types.ts";
import { WsHub } from "../src/ws/hub.ts";

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const BASE_URL = process.env.BRIDGE_URL || "http://127.0.0.1:8787";

const FAKE_SECRET_CODE = "FAKE_ONE_TIME_AUTH_CODE_749201";
const FAKE_CALLBACK_URL = `https://antigravity.google/oauth-callback?code=${FAKE_SECRET_CODE}&state=st_abc123`;
const FAKE_EMAIL = "probe-user@example.invalid";
const FAKE_BEARER = "Bearer fake_secret_bearer_token_99999";
const FAKE_VERIFY_URL =
  "https://accounts.google.com/v3/signin/continue?continue=https%3A%2F%2Fantigravity.google&rapt=FAKE_RAPT_TOKEN_42";

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

async function isGroupAlive(pgid: number): Promise<boolean> {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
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
        if (
          Number.parseInt(fields[2] ?? "", 10) === pgid &&
          fields[0] !== "Z" &&
          fields[0] !== "X"
        ) {
          return true;
        }
      } catch {
        // disappeared mid-read
      }
    }
    return false;
  } catch {
    return true;
  }
}

async function waitForFile(path: string, timeoutMs = 4000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const content = (await readFile(path, "utf8")).trim();
      if (content) return content;
    } catch {
      // not written yet
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for file: ${path}`);
}

async function waitForGroupExit(pgid: number, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isGroupAlive(pgid))) return true;
    await new Promise((r) => setTimeout(r, 60));
  }
  return !(await isGroupAlive(pgid));
}

async function main(): Promise<void> {
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const recordLog = (fn: typeof console.log, args: unknown[]) => {
    const rendered = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
    capturedLogs.push(rendered);
    fn.apply(console, args);
  };

  console.log = (...args: unknown[]) => recordLog(origLog, args);
  console.warn = (...args: unknown[]) => recordLog(origWarn, args);
  console.error = (...args: unknown[]) => recordLog(origError, args);

  const sandbox = await mkdtemp(join(tmpdir(), "phase1c-test-"));
  const projectsRoot = join(sandbox, "projects");
  const checkpointsDir = join(sandbox, "checkpoints");
  const dbPath = join(sandbox, "state.db");
  const mcpPath = join(sandbox, "gemini-config", "mcp_config.json");
  const fakeBinDir = join(sandbox, "bin");
  const fakeAgy = join(fakeBinDir, "fake-agy");
  const modeFile = join(sandbox, "mode.txt");
  const authedFile = join(sandbox, "authed.flag");
  const childPidFile = join(sandbox, "child.pid");
  const usageCountFile = join(sandbox, "usage-count.txt");

  await mkdir(projectsRoot, { recursive: true });
  await mkdir(checkpointsDir, { recursive: true });
  await mkdir(fakeBinDir, { recursive: true });

  // Harmless fake CLI implementing `login --status`, `login --no-browser`, and `usage --json`
  await writeFile(
    fakeAgy,
    `#!/usr/bin/env bash
set -euo pipefail
MODE="$(cat "${modeFile}" 2>/dev/null || echo "happy")"

if [ "\${1:-}" = "login" ] && [ "\${2:-}" = "--status" ]; then
  if [ -f "${authedFile}" ]; then
    echo "Signed in as ${FAKE_EMAIL} (Google OAuth)."
    exit 0
  fi
  exit 1
fi

if [ "\${1:-}" = "usage" ]; then
  COUNT="$(cat "${usageCountFile}" 2>/dev/null || echo "0")"
  NEXT=$((COUNT + 1))
  echo "$NEXT" > "${usageCountFile}"
  echo '{"status":"SUCCESS","response":"Gemini Models\\tFive Hour Limit Remaining\\t95%\\t2027-01-01T00:00:00Z\\n","usage":{},"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.95},{"window":"weekly","remaining_fraction":0.88}]}]}}}'
  exit 0
fi

if [ "\${1:-}" = "login" ] && [ "\${2:-}" = "--no-browser" ]; then
  if [ "$MODE" = "child" ]; then
    sleep 30 &
    CHILD_PID=$!
    echo "$$:$CHILD_PID" > "${childPidFile}"
    echo "Open this URL in a browser to sign in with Google:"
    echo "  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test&state=child_test"
    IFS= read -r _CODE || true
    kill "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
    exit 1
  fi

  # Split OAuth URL across two chunks to verify chunk-boundary assembly
  printf 'Open this URL in a browser to sign in with Google:\\n\\n  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fake-client'
  sleep 0.08
  printf '&redirect_uri=https%%3A%%2F%%2Fantigravity.google%%2Foauth-callback&state=fake_state_123\\n\\n'
  printf 'Paste the authorization code (or full callback URL) and press Enter:\\n'

  if ! IFS= read -r CODE; then
    echo "Error: login cancelled: no authorization code was entered" >&2
    exit 1
  fi

  if [ "$MODE" = "happy" ]; then
    touch "${authedFile}"
    echo "Signed in successfully as ${FAKE_EMAIL}!"
    exit 0
  fi

  if [ "$MODE" = "verify" ]; then
    echo "Account verification is required for ${FAKE_EMAIL} (code=$CODE). Please visit:" >&2
    echo "  ${FAKE_VERIFY_URL}" >&2
    exit 1
  fi

  if [ "$MODE" = "error" ]; then
    echo "Error: oauth exchange failed for ${FAKE_EMAIL} with ${FAKE_BEARER} and code=$CODE" >&2
    exit 1
  fi

  exit 1
fi

exit 0
`,
    "utf8"
  );
  await chmod(fakeAgy, 0o755);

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
    agyBin: fakeAgy,
    authCacheTtlMs: 60_000,
    usageCacheTtlMs: 60_000,
    commandTimeoutMs: 5_000,
  });
  const authFlow = new AgyAuthFlowManager({
    agyBin: fakeAgy,
    authCache: cli,
    loginTtlMs: 60_000,
    urlWaitTimeoutMs: 5_000,
    submitTimeoutMs: 5_000,
    cancelGraceMs: 500,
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

  const reqJson = async <T>(
    path: string,
    init?: RequestInit
  ): Promise<{ status: number; body: T; rawText: string }> => {
    const res = await app.request(path, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
    const rawText = await res.text();
    const body = JSON.parse(rawText) as T;
    return { status: res.status, body, rawText };
  };

  try {
    // 1. Pure parser unit tests
    await check("extractOAuthUrl handles ANSI, trailing punctuation, and absence", () => {
      const noisy =
        "\u001b[32mOpen:\u001b[0m\n  https://accounts.google.com/o/oauth2/auth?client_id=abc&state=xyz).\n";
      assert.equal(
        extractOAuthUrl(noisy),
        "https://accounts.google.com/o/oauth2/auth?client_id=abc&state=xyz"
      );
      assert.equal(extractOAuthUrl("no url here"), null);
    });

    await check("extractVerificationDetails matches Gate 1 text & continue URL", () => {
      const withUrl = extractVerificationDetails(
        `Account verification is required.\nVisit ${FAKE_VERIFY_URL}.`
      );
      assert.equal(withUrl.required, true);
      assert.equal(withUrl.verificationUrl, FAKE_VERIFY_URL);

      const textOnly = extractVerificationDetails("Account verification is required before continuing");
      assert.equal(textOnly.required, true);
      assert.equal(textOnly.verificationUrl, null);

      const normal = extractVerificationDetails(
        "https://accounts.google.com/o/oauth2/auth?client_id=abc&state=1"
      );
      assert.equal(normal.required, false);
      assert.equal(normal.verificationUrl, null);
    });

    await check("sanitizeAuthMessage strips codes, callback URLs, Bearer tokens, and emails", () => {
      const dirty = `Failed for ${FAKE_EMAIL} using ${FAKE_BEARER} at ${FAKE_CALLBACK_URL} (${FAKE_SECRET_CODE})`;
      const clean = sanitizeAuthMessage(dirty, FAKE_CALLBACK_URL);
      assert.ok(!clean.includes(FAKE_EMAIL), "email leaked");
      assert.ok(!clean.includes(FAKE_SECRET_CODE), "code leaked");
      assert.ok(!clean.includes("oauth-callback?"), "callback URL leaked");
      assert.ok(!clean.includes("fake_secret_bearer_token"), "bearer token leaked");
    });

    // 2. Initial unauthenticated status
    await check("GET /api/auth/status reports unauthenticated with zero emails or paths", async () => {
      const res = await reqJson<AuthStatusResponse>("/api/auth/status");
      assert.equal(res.status, 200);
      assert.equal(res.body.authenticated, false);
      assert.equal(res.body.pendingLogin, null);
      assert.ok(!EMAIL_RE.test(res.rawText));
      assert.ok(!res.rawText.includes(".gemini"));
    });

    // 3. Input validation on submit
    await check("POST /api/auth/login/submit rejects empty code (400) and unknown loginId (409)", async () => {
      const badCode = await reqJson("/api/auth/login/submit", {
        method: "POST",
        body: JSON.stringify({ loginId: "login_abc", code: "   " }),
      });
      assert.equal(badCode.status, 400);

      const missingId = await reqJson("/api/auth/login/submit", {
        method: "POST",
        body: JSON.stringify({ loginId: "login_does_not_exist", code: "somecode" }),
      });
      assert.equal(missingId.status, 409);
    });

    // 4. Happy-path split-chunk OAuth flow + usage cache invalidation
    await check("Happy-path start -> status -> submit callback URL authenticates & invalidates usage cache", async () => {
      await writeFile(modeFile, "happy", "utf8");
      // Prime usage cache before login
      const usageBefore = await cli.getUsage();
      assert.equal(usageBefore.cached, false);
      const usageCached = await cli.getUsage();
      assert.equal(usageCached.cached, true);

      const started = await reqJson<{ loginId: string; authUrl: string }>("/api/auth/login/start", {
        method: "POST",
      });
      assert.equal(started.status, 200);
      assert.ok(started.body.loginId.startsWith("login_"));
      assert.equal(
        started.body.authUrl,
        "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fake-client&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=fake_state_123"
      );

      const midStatus = await reqJson<AuthStatusResponse>("/api/auth/status");
      assert.equal(midStatus.status, 200);
      assert.equal(midStatus.body.pendingLogin?.loginId, started.body.loginId);
      assert.equal(midStatus.body.pendingLogin?.state, "awaiting_code");
      assert.ok(!EMAIL_RE.test(midStatus.rawText));

      const submitted = await reqJson<AuthSubmitResponse>("/api/auth/login/submit", {
        method: "POST",
        body: JSON.stringify({ loginId: started.body.loginId, code: FAKE_CALLBACK_URL }),
      });
      assert.equal(submitted.status, 200);
      assert.equal(submitted.body.status, "authenticated");
      assert.ok(!EMAIL_RE.test(submitted.rawText));
      assert.ok(!submitted.rawText.includes(FAKE_SECRET_CODE));

      const afterStatus = await reqJson<AuthStatusResponse>("/api/auth/status");
      assert.equal(afterStatus.body.authenticated, true);
      assert.equal(afterStatus.body.pendingLogin, null);

      const usageAfter = await cli.getUsage();
      assert.equal(usageAfter.cached, false, "usage cache should be invalidated after login");
      const count = Number.parseInt((await readFile(usageCountFile, "utf8")).trim(), 10);
      assert.equal(count, 2);
    });

    // 5. Gate 1 Account Verification path
    await check("Account verification path extracts continue URL and strips email/code", async () => {
      await rm(authedFile, { force: true });
      await writeFile(modeFile, "verify", "utf8");

      const started = await reqJson<{ loginId: string; authUrl: string }>("/api/auth/login/start", {
        method: "POST",
      });
      assert.equal(started.status, 200);

      const submitted = await reqJson<AuthSubmitResponse>("/api/auth/login/submit", {
        method: "POST",
        body: JSON.stringify({ loginId: started.body.loginId, code: FAKE_SECRET_CODE }),
      });
      assert.equal(submitted.status, 200);
      assert.equal(submitted.body.status, "verification_required");
      if (submitted.body.status === "verification_required") {
        assert.equal(submitted.body.verificationUrl, FAKE_VERIFY_URL);
        assert.ok(!EMAIL_RE.test(submitted.body.message), "email leaked in verification message");
        assert.ok(
          !submitted.body.message.includes(FAKE_SECRET_CODE),
          "code leaked in verification message"
        );
      }

      const afterStatus = await reqJson<AuthStatusResponse>("/api/auth/status");
      assert.equal(afterStatus.body.pendingLogin, null);
    });

    // 6. Error sanitization path
    await check("Error path strips email, Bearer token, and echoed auth code", async () => {
      await writeFile(modeFile, "error", "utf8");
      const started = await reqJson<{ loginId: string; authUrl: string }>("/api/auth/login/start", {
        method: "POST",
      });
      const submitted = await reqJson<AuthSubmitResponse>("/api/auth/login/submit", {
        method: "POST",
        body: JSON.stringify({ loginId: started.body.loginId, code: FAKE_SECRET_CODE }),
      });
      assert.equal(submitted.status, 200);
      assert.equal(submitted.body.status, "error");
      if (submitted.body.status === "error") {
        assert.ok(!EMAIL_RE.test(submitted.body.message), "email leaked in error");
        assert.ok(!submitted.body.message.includes(FAKE_SECRET_CODE), "code leaked in error");
        assert.ok(
          !submitted.body.message.includes("fake_secret_bearer_token"),
          "bearer token leaked in error"
        );
      }
    });

    // 7. Single-flight replacement + cancel process-group reaping
    await check("Cancel and single-flight restart cleanly reap detached child process groups", async () => {
      await writeFile(modeFile, "child", "utf8");
      await rm(childPidFile, { force: true });

      const first = await reqJson<{ loginId: string; authUrl: string }>("/api/auth/login/start", {
        method: "POST",
      });
      assert.equal(first.status, 200);
      const pids1 = (await waitForFile(childPidFile)).split(":");
      const pgid1 = Number.parseInt(pids1[0] ?? "0", 10);
      assert.ok(pgid1 > 0 && (await isGroupAlive(pgid1)), "first login group should be alive");

      // Starting a second login cancels & reaps the first group cleanly
      await rm(childPidFile, { force: true });
      const second = await reqJson<{ loginId: string; authUrl: string }>("/api/auth/login/start", {
        method: "POST",
      });
      assert.equal(second.status, 200);
      assert.notEqual(second.body.loginId, first.body.loginId);
      assert.ok(await waitForGroupExit(pgid1), "first login group should be reaped on replacement");

      const pids2 = (await waitForFile(childPidFile)).split(":");
      const pgid2 = Number.parseInt(pids2[0] ?? "0", 10);
      assert.ok(pgid2 > 0 && (await isGroupAlive(pgid2)), "second login group should be alive");

      const cancelled = await reqJson<{ ok: true; cancelled: boolean }>("/api/auth/login/cancel", {
        method: "POST",
        body: JSON.stringify({ loginId: second.body.loginId }),
      });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.cancelled, true);
      assert.ok(await waitForGroupExit(pgid2), "second login group should be reaped on cancel");
    });

    // 8. TTL expiry + shutdown reaping
    await check("TTL expiry and shutdown() cleanly reap pending login process groups", async () => {
      await writeFile(modeFile, "child", "utf8");
      const shortTtlFlow = new AgyAuthFlowManager({
        agyBin: fakeAgy,
        authCache: cli,
        loginTtlMs: 350,
        urlWaitTimeoutMs: 5_000,
        submitTimeoutMs: 5_000,
        cancelGraceMs: 300,
      });

      await rm(childPidFile, { force: true });
      const started = await shortTtlFlow.startLogin();
      const pgidTtl = Number.parseInt(((await waitForFile(childPidFile)).split(":")[0]) ?? "0", 10);
      assert.ok(pgidTtl > 0 && (await isGroupAlive(pgidTtl)));
      await new Promise((r) => setTimeout(r, 600));
      assert.ok(await waitForGroupExit(pgidTtl), "expired TTL login group should be reaped");
      await assert.rejects(() => shortTtlFlow.submitCode(started.loginId, "late-code"));

      const shutdownFlow = new AgyAuthFlowManager({
        agyBin: fakeAgy,
        authCache: cli,
        loginTtlMs: 60_000,
        urlWaitTimeoutMs: 5_000,
        submitTimeoutMs: 5_000,
        cancelGraceMs: 300,
      });
      await rm(childPidFile, { force: true });
      await shutdownFlow.startLogin();
      const pgidShut = Number.parseInt(((await waitForFile(childPidFile)).split(":")[0]) ?? "0", 10);
      assert.ok(pgidShut > 0 && (await isGroupAlive(pgidShut)));
      await shutdownFlow.shutdown();
      assert.ok(await waitForGroupExit(pgidShut), "shutdown() must reap pending login group");
    });

    // 9. Console log audit
    await check("Zero fake auth codes, callback URLs, Bearer tokens, or emails in console output", () => {
      const joined = capturedLogs.join("\n");
      assert.ok(!joined.includes(FAKE_SECRET_CODE), "secret code appeared in logs");
      assert.ok(!joined.includes(FAKE_EMAIL), "email appeared in logs");
      assert.ok(!joined.includes("fake_secret_bearer_token"), "bearer token appeared in logs");
      assert.ok(!joined.includes("oauth-callback?code="), "callback URL appeared in logs");
    });

    // 10. Live bridge checks against http://127.0.0.1:8787 (when reachable)
    await check("Live GET /api/auth/status & /api/health report authenticated with zero emails", async () => {
      const statusRes = await fetch(`${BASE_URL}/api/auth/status`);
      const statusRaw = await statusRes.text();
      assert.equal(statusRes.status, 200);
      const statusBody = JSON.parse(statusRaw) as AuthStatusResponse;
      assert.equal(statusBody.authenticated, true);
      assert.equal(statusBody.pendingLogin, null);
      assert.ok(!EMAIL_RE.test(statusRaw), "email leaked from live /api/auth/status");
      assert.ok(!statusRaw.includes(".gemini"), "token path leaked from live /api/auth/status");

      const healthRes = await fetch(`${BASE_URL}/api/health`);
      const healthRaw = await healthRes.text();
      assert.equal(healthRes.status, 200);
      const healthBody = JSON.parse(healthRaw) as { authenticated: boolean };
      assert.equal(healthBody.authenticated, true);
      assert.ok(!EMAIL_RE.test(healthRaw), "email leaked from live /api/health");
    });

    await check("Live real agy credentials remain completely intact (exit 0, output discarded)", async () => {
      const proc = Bun.spawn(["agy", "login", "--status"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      const exitCode = await proc.exited;
      assert.equal(exitCode, 0, "real agy login --status must remain authenticated");
    });
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    await authFlow.shutdown();
    await processes.shutdown();
    await sessions.shutdown();
    store.close();
    await rm(sandbox, { recursive: true, force: true });
  }

  console.log(`\nPhase 1C Suite: ${passed} / ${passed} checks passed`);
}

main().catch((err) => {
  console.error("Phase 1C Suite FAILED:", err);
  process.exit(1);
});
