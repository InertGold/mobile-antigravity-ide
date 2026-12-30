import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { websocket } from "@hono/bun";
import { AcpSessionManager } from "./manager.ts";
import { AgyCliService } from "../cli/agy-cli.ts";
import { AgyAuthFlowManager } from "../cli/auth-flow.ts";
import type { BridgeConfig } from "../config.ts";
import { ConfigManager } from "../config/manager.ts";
import { EventStore } from "../db/store.ts";
import { ShadowCheckpointManager } from "../git/checkpoints.ts";
import { JailedGitService } from "../git/service.ts";
import { PreviewErrorBuffer } from "../runtime/preview-errors.ts";
import { ProcessManager } from "../runtime/process-manager.ts";
import { createBridgeApp } from "../server.ts";
import type {
  PermissionRequestPayload,
  SessionStateResponse,
  WsReplayCompleteFrame,
  WsServerFrame,
} from "../types.ts";
import { WsHub } from "../ws/hub.ts";

/**
 * Minimal mock `agy` executable speaking ACP JSON-RPC ndjson over stdio.
 * Emits a daemon CommandLine tool_call + requestPermission referencing that toolCallId
 * (deliberately omitting rawInput on requestPermission to test enrichment!).
 */
const MOCK_AGY_SCRIPT = `#!/usr/bin/env bun
import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let currentSessionId = "acp-mock-session";
let pendingPromptRpcId = null;
let pendingPermRpcId = null;
let permSeq = 0;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "mock-agy", version: "0.0.1" },
      },
    });
    return;
  }

  if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: currentSessionId },
    });
    return;
  }

  if (msg.method === "session/resume") {
    currentSessionId = msg.params?.sessionId || currentSessionId;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: currentSessionId },
    });
    return;
  }

  if (msg.method === "session/set_config_option") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { configOptions: [] },
    });
    return;
  }

  if (msg.method === "session/prompt") {
    pendingPromptRpcId = msg.id;
    permSeq += 1;
    const toolCallId = "tc_daemon_" + permSeq;
    pendingPermRpcId = "perm_rpc_" + permSeq;

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: currentSessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId,
          title: "run_command",
          kind: "execute",
          status: "pending",
          rawInput: {
            CommandLine: "bun -e \\"Bun.serve({port:3000,fetch:()=>new Response('hi')})\\"",
            IsDaemon: true,
          },
        },
      },
    });

    send({
      jsonrpc: "2.0",
      id: pendingPermRpcId,
      method: "session/request_permission",
      params: {
        sessionId: currentSessionId,
        toolCall: { toolCallId, title: "run_command" },
        options: [
          { optionId: "opt_allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "opt_allow_session", name: "Allow for session", kind: "allow_always" },
          { optionId: "opt_reject_once", name: "Deny", kind: "reject_once" },
        ],
      },
    });
    return;
  }

  if (msg.method === "session/cancel") {
    if (pendingPromptRpcId !== null) {
      send({ jsonrpc: "2.0", id: pendingPromptRpcId, result: { stopReason: "cancelled" } });
      pendingPromptRpcId = null;
      pendingPermRpcId = null;
    }
    return;
  }

  if (msg.id === pendingPermRpcId && msg.result) {
    const outcome = msg.result.outcome;
    pendingPermRpcId = null;
    if (pendingPromptRpcId !== null) {
      const stopReason = outcome?.outcome === "selected" ? "end_turn" : "cancelled";
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: currentSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "perm_outcome=" + JSON.stringify(outcome) },
          },
        },
      });
      send({ jsonrpc: "2.0", id: pendingPromptRpcId, result: { stopReason } });
      pendingPromptRpcId = null;
    }
  }
});
`;

async function openWs(url: string): Promise<{
  ws: WebSocket;
  frames: WsServerFrame[];
  waitFor: (pred: (f: WsServerFrame) => boolean, label: string, timeoutMs?: number) => Promise<WsServerFrame>;
}> {
  const frames: WsServerFrame[] = [];
  const waiters: Array<{
    pred: (f: WsServerFrame) => boolean;
    resolve: (f: WsServerFrame) => void;
    reject: (err: Error) => void;
    timer: Timer;
  }> = [];

  const ws = new WebSocket(url);
  ws.addEventListener("message", (evt) => {
    const frame = JSON.parse(String(evt.data)) as WsServerFrame;
    frames.push(frame);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i]!;
      if (w.pred(frame)) {
        clearTimeout(w.timer);
        waiters.splice(i, 1);
        w.resolve(frame);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WS open timeout: ${url}`)), 4000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`WS error: ${url}`));
    });
  });

  return {
    ws,
    frames,
    waitFor(pred, label, timeoutMs = 5000) {
      const existing = frames.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise<WsServerFrame>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs);
        waiters.push({ pred, resolve, reject, timer });
      });
    },
  };
}

describe("ACP permission replay, cancel cleanup, and daemon enrichment", () => {
  let sandbox = "";
  let baseUrl = "";
  let wsBase = "";
  let projectId = "";
  let server: Bun.Server<unknown>;
  let store: EventStore;
  let authFlow: AgyAuthFlowManager;
  let processes: ProcessManager;
  let sessions: AcpSessionManager;

  beforeAll(async () => {
    sandbox = await mkdtemp(join(tmpdir(), "perm-replay-test-"));
    const projectsRoot = join(sandbox, "projects");
    const checkpointsDir = join(sandbox, "checkpoints");
    const dbPath = join(sandbox, "state.db");
    const mcpPath = join(sandbox, "mcp.json");
    const mockAgyPath = join(sandbox, "mock-agy.ts");
    await mkdir(projectsRoot, { recursive: true });
    await mkdir(checkpointsDir, { recursive: true });
    await writeFile(mockAgyPath, MOCK_AGY_SCRIPT, "utf8");
    await chmod(mockAgyPath, 0o755);

    const config: BridgeConfig = {
      port: 0,
      host: "127.0.0.1",
      projectsRoot,
      dbPath,
      checkpointsDir,
      appDistDir: join(sandbox, "no-dist"),
      agyBin: mockAgyPath,
      permissionTimeoutMs: 30_000,
      turnTimeoutMs: 10_000,
      usageCacheTtlMs: 60_000,
      authCacheTtlMs: 60_000,
      maxFileBytes: 2 * 1024 * 1024,
      maxRunningProcesses: 2,
      mcpConfigPath: mcpPath,
      circuitBreakerThreshold: 3,
      circuitBreakerCooldownMs: 1000,
      maxPromptsPerSession: 20,
    };

    store = new EventStore(dbPath);
    const hub = new WsHub(store);
    const cli = new AgyCliService({
      agyBin: mockAgyPath,
      authCacheTtlMs: 60_000,
      usageCacheTtlMs: 60_000,
    });
    authFlow = new AgyAuthFlowManager({ agyBin: mockAgyPath, authCache: cli });
    const checkpoints = new ShadowCheckpointManager(projectsRoot, checkpointsDir, store);
    const git = new JailedGitService(projectsRoot, config.maxFileBytes);
    processes = new ProcessManager(projectsRoot, 2);
    const configManager = new ConfigManager(projectsRoot, mcpPath);
    const previewErrors = new PreviewErrorBuffer();
    sessions = new AcpSessionManager(config, store, hub, checkpoints);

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

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: app.fetch,
      websocket,
    });

    baseUrl = `http://127.0.0.1:${server.port}`;
    wsBase = `ws://127.0.0.1:${server.port}`;

    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "perm-demo" }),
    });
    const projData = (await projRes.json()) as { project: { id: string } };
    projectId = projData.project.id;
  });

  afterAll(async () => {
    await authFlow.shutdown();
    await processes.shutdown();
    await sessions.shutdown();
    store.close();
    server.stop(true);
    await rm(sandbox, { recursive: true, force: true });
  });

  test("replays unresolved daemon/CommandLine permission on WS reconnect even with latest last_event_id and resolves cleanly", async () => {
    const sessRes = await fetch(`${baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    expect(sessRes.status).toBe(201);
    const { session } = (await sessRes.json()) as { session: { id: string } };

    // Connect client 1 and trigger permission request
    const c1 = await openWs(`${wsBase}/ws?sessionId=${session.id}&last_event_id=0`);
    const replay1 = (await c1.waitFor(
      (f) => f.kind === "replay_complete",
      "initial replay_complete"
    )) as WsReplayCompleteFrame;
    expect(replay1.pendingPermissions).toEqual([]);

    c1.ws.send(JSON.stringify({ type: "prompt", text: "Start daemon server" }));
    const permFrame = await c1.waitFor(
      (f) => f.kind === "event" && f.type === "session/request_permission",
      "session/request_permission"
    );
    const statusFrame = await c1.waitFor(
      (f) =>
        f.kind === "event" &&
        f.type === "session_status" &&
        (f.payload as { status?: string })?.status === "awaiting_approval",
      "awaiting_approval status"
    );
    expect(permFrame.kind).toBe("event");
    expect(statusFrame.kind).toBe("event");
    if (permFrame.kind === "event" && statusFrame.kind === "event") {
      // Permission event MUST be persisted/sent before awaiting_approval status
      expect(permFrame.event_id).toBeLessThan(statusFrame.event_id);
      const payload = permFrame.payload as PermissionRequestPayload;
      expect(payload.isDaemon).toBe(true);
      expect(payload.command).toContain("Bun.serve");
      expect(payload.options.map((o) => o.kind)).toEqual([
        "allow_once",
        "allow_always",
        "reject_once",
      ]);
    }

    // Disconnect client 1 completely
    c1.ws.close();
    await new Promise((r) => setTimeout(r, 50));

    // Check REST GET /api/sessions/:id returns status + full pending permission
    const stateRes = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as SessionStateResponse;
    expect(state.status).toBe("awaiting_approval");
    expect(state.pendingPermissions.length).toBe(1);
    expect(state.pendingPermissions[0]?.isDaemon).toBe(true);
    expect(state.pendingPermissions[0]?.command).toContain("Bun.serve");

    // Reconnect client 2 with last_event_id = latestEventId (so 0 missed events replay!)
    const c2 = await openWs(
      `${wsBase}/ws?sessionId=${session.id}&last_event_id=${state.latestEventId}`
    );
    const replay2 = (await c2.waitFor(
      (f) => f.kind === "replay_complete",
      "reconnect replay_complete"
    )) as WsReplayCompleteFrame;
    expect(replay2.replayedCount).toBe(0);
    expect(replay2.status).toBe("awaiting_approval");
    expect(replay2.pendingPermissions.length).toBe(1);
    expect(replay2.pendingPermissions[0]?.requestId).toBe(state.pendingPermissions[0]?.requestId);
    expect(replay2.pendingPermissions[0]?.command).toContain("Bun.serve");
    expect(replay2.pendingPermissions[0]?.isDaemon).toBe(true);

    // Approve allow_once over client 2
    const targetReq = replay2.pendingPermissions[0]!;
    c2.ws.send(
      JSON.stringify({
        type: "permission_response",
        requestId: targetReq.requestId,
        optionId: "opt_allow_once",
      })
    );

    await c2.waitFor(
      (f) => f.kind === "event" && f.type === "permission_resolved",
      "permission_resolved"
    );
    await c2.waitFor(
      (f) => f.kind === "event" && f.type === "turn_complete",
      "turn_complete"
    );
    await c2.waitFor(
      (f) =>
        f.kind === "event" &&
        f.type === "session_status" &&
        (f.payload as { status?: string })?.status === "idle",
      "idle status after approval"
    );
    c2.ws.close();

    const afterState = (await (await fetch(`${baseUrl}/api/sessions/${session.id}`)).json()) as SessionStateResponse;
    expect(afterState.status).toBe("idle");
    expect(afterState.pendingPermissions).toEqual([]);
  });

  test("cancelling a turn clears pending permissions and Approval needed status", async () => {
    const sessRes = await fetch(`${baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    const c = await openWs(`${wsBase}/ws?sessionId=${session.id}&last_event_id=0`);
    await c.waitFor((f) => f.kind === "replay_complete", "replay_complete");

    c.ws.send(JSON.stringify({ type: "prompt", text: "Run daemon" }));
    await c.waitFor(
      (f) => f.kind === "event" && f.type === "session/request_permission",
      "permission request before cancel"
    );

    c.ws.send(JSON.stringify({ type: "cancel" }));
    const resolved = await c.waitFor(
      (f) => f.kind === "event" && f.type === "permission_resolved",
      "permission_resolved on cancel"
    );
    expect((resolved as { payload: { reason: string } }).payload.reason).toBe("cancel");

    await c.waitFor(
      (f) => f.kind === "event" && f.type === "turn_complete",
      "turn_complete on cancel"
    );
    await c.waitFor(
      (f) =>
        f.kind === "event" &&
        f.type === "session_status" &&
        (f.payload as { status?: string })?.status === "idle",
      "idle status after cancel"
    );
    c.ws.close();

    const stateRes = await fetch(`${baseUrl}/api/sessions/${session.id}`);
    const state = (await stateRes.json()) as SessionStateResponse;
    expect(state.status).toBe("idle");
    expect(state.pendingPermissions).toEqual([]);
  });

  test("heals stale awaiting_approval status in SQLite when no live pending permissions exist", async () => {
    const orphan = store.createSession(projectId, null);
    store.updateSessionStatus(orphan.id, "awaiting_approval");

    const stateRes = await fetch(`${baseUrl}/api/sessions/${orphan.id}`);
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as SessionStateResponse;
    expect(state.status).toBe("idle");
    expect(state.pendingPermissions).toEqual([]);

    const c = await openWs(`${wsBase}/ws?sessionId=${orphan.id}&last_event_id=0`);
    const replay = (await c.waitFor(
      (f) => f.kind === "replay_complete",
      "orphan replay_complete"
    )) as WsReplayCompleteFrame;
    expect(replay.status).toBe("idle");
    expect(replay.pendingPermissions).toEqual([]);
    c.ws.close();
  });

  test("generates globally unique UUID-based permission requestIds (never resets to _1)", async () => {
    const sessRes = await fetch(`${baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };
    const seenIds = new Set<string>();

    const c = await openWs(`${wsBase}/ws?sessionId=${session.id}&last_event_id=0`);
    await c.waitFor((f) => f.kind === "replay_complete", "replay_complete");

    for (let i = 0; i < 2; i++) {
      c.ws.send(JSON.stringify({ type: "prompt", text: `turn ${i}` }));
      const perm = await c.waitFor(
        (f) =>
          f.kind === "event" &&
          f.type === "session/request_permission" &&
          !seenIds.has((f.payload as PermissionRequestPayload).requestId),
        `perm ${i}`
      );
      const reqId = ((perm as { payload: PermissionRequestPayload }).payload).requestId;
      expect(reqId).toMatch(/^perm_[0-9a-f-]{8}_[0-9a-f-]{12}$/);
      expect(seenIds.has(reqId)).toBe(false);
      seenIds.add(reqId);

      c.ws.send(
        JSON.stringify({
          type: "permission_response",
          requestId: reqId,
          optionId: "opt_reject_once",
        })
      );
      await c.waitFor(
        (f) =>
          f.kind === "event" &&
          f.type === "permission_resolved" &&
          (f.payload as { requestId: string }).requestId === reqId,
        `resolved ${i}`
      );
      await c.waitFor(
        (f) =>
          f.kind === "event" &&
          f.type === "session_status" &&
          (f.payload as { status?: string }).status === "idle",
        `idle ${i}`
      );
    }
    expect(seenIds.size).toBe(2);
    c.ws.close();
  });

  test("regression: cancel -> switch to always-proceed -> auto-approve run_command resolves ACP RPC and completes turn", async () => {
    const sessRes = await fetch(`${baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };
    const c = await openWs(`${wsBase}/ws?sessionId=${session.id}&last_event_id=0`);
    await c.waitFor((f) => f.kind === "replay_complete", "replay_complete");

    // Turn 1: prompt emits pending permission, then user cancels turn
    c.ws.send(JSON.stringify({ type: "prompt", text: "first turn" }));
    await c.waitFor(
      (f) => f.kind === "event" && f.type === "session/request_permission",
      "first perm"
    );
    c.ws.send(JSON.stringify({ type: "cancel" }));
    await c.waitFor(
      (f) => f.kind === "event" && f.type === "turn_complete",
      "first turn cancelled"
    );

    // Switch execution mode to always-proceed ("Proceed")
    const modeRes = await fetch(`${baseUrl}/api/sessions/${session.id}/mode`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "always-proceed" }),
    });
    expect(modeRes.status).toBe(200);

    try {
      // Turn 2: must immediately respond to mock agy's JSON-RPC request_permission and finish end_turn!
      c.ws.send(JSON.stringify({ type: "prompt", text: "Close it" }));
      const autoResolved = await c.waitFor(
        (f) =>
          f.kind === "event" &&
          f.type === "permission_resolved" &&
          (f.payload as { autoApproved?: boolean }).autoApproved === true,
        "auto_approved event",
        4000
      );
      expect((autoResolved as { payload: { reason?: string } }).payload.reason).toBe(
        "auto_approved"
      );

      const agentMsg = await c.waitFor(
        (f) =>
          f.kind === "event" &&
          f.type === "agent_message_chunk" &&
          JSON.stringify(f.payload).includes("perm_outcome="),
        "mock agy received RPC response",
        4000
      );
      expect(JSON.stringify(agentMsg)).toContain("opt_allow_once");

      const done = await c.waitFor(
        (f) =>
          f.kind === "event" &&
          f.type === "turn_complete" &&
          (f.payload as { stopReason?: string }).stopReason === "end_turn",
        "second turn completed",
        4000
      );
      expect(done.kind).toBe("event");
    } finally {
      // Reset mode back to default so test suite leaves store clean
      await fetch(`${baseUrl}/api/preferences/mode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "default" }),
      });
      c.ws.close();
    }
  });
});
