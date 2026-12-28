import { mkdir, writeFile } from "node:fs/promises";
import type {
  PermissionRequestPayload,
  PermissionResolvedPayload,
  WsServerFrame,
} from "../src/types.ts";

const BASE_URL = process.env.BRIDGE_URL || "http://127.0.0.1:8787";
const WS_BASE = BASE_URL.replace(/^http/, "ws");
const PROJECT_NAME = process.env.TEST_PROJECT || "gate2-perm-test";
const OUT_FILE = process.env.OUT_FILE || "/tmp/gate2/permission-capture.json";
const TURN_TIMEOUT_MS = 120_000;

async function ensureProject(name: string): Promise<{ id: string; name: string }> {
  const listRes = await fetch(`${BASE_URL}/api/projects`);
  if (!listRes.ok) throw new Error(`GET /api/projects failed: ${listRes.status}`);
  const listData = (await listRes.json()) as { projects: Array<{ id: string; name: string }> };
  const existing = listData.projects.find((p) => p.name === name);
  if (existing) return existing;

  const createRes = await fetch(`${BASE_URL}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!createRes.ok) {
    throw new Error(`POST /api/projects failed: ${createRes.status} ${await createRes.text()}`);
  }
  const created = (await createRes.json()) as { project: { id: string; name: string } };
  return created.project;
}

async function createSession(projectId: string): Promise<{ id: string; acp_session_id: string | null }> {
  const res = await fetch(`${BASE_URL}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId }),
  });
  if (!res.ok) {
    throw new Error(`POST /api/sessions failed: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as { session: { id: string; acp_session_id: string | null } };
  return data.session;
}

async function run(): Promise<void> {
  await mkdir("/tmp/gate2", { recursive: true });
  const project = await ensureProject(PROJECT_NAME);
  const session = await createSession(project.id);
  console.log(`[perm-test] Created session ${session.id} (acp=${session.acp_session_id}) in project ${project.name}`);

  const capturedPermissionRequests: PermissionRequestPayload[] = [];
  const capturedPermissionResolved: PermissionResolvedPayload[] = [];
  const sentResponses: Array<{ type: "permission_response"; requestId: string; optionId: string }> = [];
  const toolCalls: unknown[] = [];
  const toolCallUpdates: unknown[] = [];
  let assistantText = "";
  let turnComplete: unknown = null;
  let turnError: unknown = null;

  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?sessionId=${encodeURIComponent(session.id)}&last_event_id=0`);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for permission test turn to complete"));
    }, TURN_TIMEOUT_MS);

    ws.onmessage = (evt) => {
      const frame = JSON.parse(String(evt.data)) as WsServerFrame;
      if (frame.kind === "replay_complete") {
        const prompt =
          "Run the exact shell command `echo perm-check` using your command execution tool, " +
          "then reply with its exact output.";
        ws.send(JSON.stringify({ type: "prompt", text: prompt }));
        return;
      }
      if (frame.kind === "error") {
        clearTimeout(timer);
        ws.close();
        reject(new Error(`WS error: ${frame.code} ${frame.message}`));
        return;
      }
      if (frame.kind !== "event") return;

      if (frame.type === "session/request_permission") {
        const payload = frame.payload as PermissionRequestPayload;
        capturedPermissionRequests.push(payload);
        console.log("[perm-test] CAPTURED session/request_permission:", JSON.stringify(payload.rawParams, null, 2));

        const allowOnce = payload.options.find((opt) => opt.kind === "allow_once");
        if (!allowOnce) {
          console.warn("[perm-test] No allow_once option found; options=", payload.options);
          ws.send(
            JSON.stringify({
              type: "permission_response",
              requestId: payload.requestId,
              optionId: payload.options[0]?.optionId ?? "cancelled",
            })
          );
          return;
        }

        const reply = {
          type: "permission_response" as const,
          requestId: payload.requestId,
          optionId: allowOnce.optionId,
        };
        sentResponses.push(reply);
        console.log("[perm-test] Sending allow_once reply over WS:", JSON.stringify(reply));
        ws.send(JSON.stringify(reply));
      } else if (frame.type === "permission_resolved") {
        capturedPermissionResolved.push(frame.payload as PermissionResolvedPayload);
      } else if (frame.type === "tool_call") {
        toolCalls.push(frame.payload);
      } else if (frame.type === "tool_call_update") {
        toolCallUpdates.push(frame.payload);
      } else if (frame.type === "agent_message_chunk") {
        const p = frame.payload as { update?: { content?: { type?: string; text?: string } } };
        if (p.update?.content?.type === "text" && p.update.content.text) {
          assistantText += p.update.content.text;
        }
      } else if (frame.type === "turn_complete") {
        turnComplete = frame.payload;
        clearTimeout(timer);
        ws.close(1000, "Permission test done");
        resolve();
      } else if (frame.type === "turn_error") {
        turnError = frame.payload;
        clearTimeout(timer);
        ws.close(1000, "Permission test error");
        resolve();
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WebSocket error during permission test"));
    };
  });

  const report = {
    passed:
      capturedPermissionRequests.length > 0 &&
      capturedPermissionResolved.some((r) => r.outcome.outcome === "selected" && r.selectedKind === "allow_once") &&
      turnComplete !== null &&
      turnError === null &&
      assistantText.includes("perm-check"),
    sessionId: session.id,
    acpSessionId: session.acp_session_id,
    permissionRequestCount: capturedPermissionRequests.length,
    capturedPermissionRequests,
    sentResponses,
    capturedPermissionResolved,
    toolCalls,
    toolCallUpdates,
    assistantText: assistantText.trim(),
    turnComplete,
    turnError,
  };

  await writeFile(OUT_FILE, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("\n=== TEST B: PERMISSION REPORT ===");
  console.log(JSON.stringify(report, null, 2));

  if (!report.passed) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("[perm-test] FAILED:", err);
  process.exit(1);
});
