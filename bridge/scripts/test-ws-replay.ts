import { mkdir, writeFile } from "node:fs/promises";
import type { BridgeEvent, WsServerFrame } from "../src/types.ts";

const BASE_URL = process.env.BRIDGE_URL || "http://127.0.0.1:8787";
const WS_BASE = BASE_URL.replace(/^http/, "ws");
const PROJECT_NAME = process.env.TEST_PROJECT || "gate2-replay-test";
const OUT_FILE = process.env.OUT_FILE || "/tmp/gate2/replay-report.json";
const DISCONNECT_AFTER_CHUNKS = Number.parseInt(process.env.DISCONNECT_AFTER_CHUNKS || "3", 10);
const WAIT_WHILE_DISCONNECTED_MS = Number.parseInt(process.env.WAIT_MS || "2000", 10);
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run(): Promise<void> {
  await mkdir("/tmp/gate2", { recursive: true });
  const project = await ensureProject(PROJECT_NAME);
  const session = await createSession(project.id);
  console.log(`[replay-test] Created session ${session.id} (acp=${session.acp_session_id}) in project ${project.name}`);

  const beforeDisconnect: Array<Extract<WsServerFrame, { kind: "event" }>> = [];
  const replayedEvents: Array<Extract<WsServerFrame, { kind: "event" }>> = [];
  const liveAfterReplay: Array<Extract<WsServerFrame, { kind: "event" }>> = [];
  let replayCompleteInfo: Extract<WsServerFrame, { kind: "replay_complete" }> | null = null;
  let lastSeenBeforeDisconnect = 0;

  // Phase 1: Connect, send prompt, disconnect mid-stream after first few events/chunks
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws?sessionId=${encodeURIComponent(session.id)}&last_event_id=0`);
    let disconnected = false;
    let chunkCount = 0;
    const timer = setTimeout(() => {
      if (!disconnected) {
        ws.close();
        reject(new Error("Timed out waiting for initial streaming events before disconnect"));
      }
    }, TURN_TIMEOUT_MS);

    ws.onmessage = (evt) => {
      const frame = JSON.parse(String(evt.data)) as WsServerFrame;
      if (frame.kind === "replay_complete") {
        // Send a multi-line streaming prompt with no tools so it streams plenty of chunks smoothly
        const prompt =
          "Do not call any tools. Write a numbered list from 1 to 100 where each line contains the number, " +
          "one vivid English adjective, one space-themed noun, and a 3-word poetic phrase, e.g. " +
          "'1. Cosmic Nebula — drifts beyond time'. Finish with the single word DONE.";
        ws.send(JSON.stringify({ type: "prompt", text: prompt }));
        return;
      }
      if (frame.kind === "error") {
        clearTimeout(timer);
        ws.close();
        reject(new Error(`WS error before disconnect: ${frame.code} ${frame.message}`));
        return;
      }
      if (frame.kind === "event") {
        beforeDisconnect.push(frame);
        lastSeenBeforeDisconnect = frame.event_id;
        if (frame.type === "agent_message_chunk") {
          chunkCount += 1;
        }
        if (
          !disconnected &&
          (chunkCount >= DISCONNECT_AFTER_CHUNKS || frame.type === "turn_complete")
        ) {
          disconnected = true;
          clearTimeout(timer);
          console.log(
            `[replay-test] Disconnecting intentionally at event_id=${lastSeenBeforeDisconnect} ` +
              `(received=${beforeDisconnect.length}, streamChunks=${chunkCount}, lastType=${frame.type})`
          );
          ws.close(1000, "Intentional mid-stream disconnect");
          resolve();
        }
      }
    };

    ws.onerror = () => {
      if (!disconnected) {
        clearTimeout(timer);
        reject(new Error("WebSocket error during phase 1"));
      }
    };
  });

  // Phase 2: Wait while agent keeps running on the bridge
  console.log(`[replay-test] Waiting ${WAIT_WHILE_DISCONNECTED_MS}ms while disconnected...`);
  await sleep(WAIT_WHILE_DISCONNECTED_MS);

  // Phase 3: Reconnect with ?last_event_id=<lastSeen> and collect through turn_complete
  let sawTurnComplete = beforeDisconnect.some((e) => e.type === "turn_complete");
  let sawTurnError = false;
  let turnErrorMsg: string | null = null;

  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(
      `${WS_BASE}/ws?sessionId=${encodeURIComponent(session.id)}&last_event_id=${lastSeenBeforeDisconnect}`
    );
    let inReplay = true;
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for turn completion after reconnect"));
    }, TURN_TIMEOUT_MS);

    ws.onmessage = (evt) => {
      const frame = JSON.parse(String(evt.data)) as WsServerFrame;
      if (frame.kind === "replay_complete") {
        replayCompleteInfo = frame;
        inReplay = false;
        console.log(
          `[replay-test] replay_complete: lastEventId=${frame.lastEventId}, latestEventId=${frame.latestEventId}, ` +
            `replayedCount=${frame.replayedCount}, status=${frame.status}`
        );
        if (sawTurnComplete) {
          clearTimeout(timer);
          ws.close(1000, "Already completed");
          resolve();
        }
        return;
      }
      if (frame.kind === "error") {
        clearTimeout(timer);
        ws.close();
        reject(new Error(`WS error after reconnect: ${frame.code} ${frame.message}`));
        return;
      }
      if (frame.kind === "event") {
        if (inReplay) {
          replayedEvents.push(frame);
        } else {
          liveAfterReplay.push(frame);
        }
        if (frame.type === "turn_complete") {
          sawTurnComplete = true;
          clearTimeout(timer);
          ws.close(1000, "Turn complete");
          resolve();
        } else if (frame.type === "turn_error") {
          sawTurnError = true;
          turnErrorMsg = JSON.stringify(frame.payload);
          clearTimeout(timer);
          ws.close(1000, "Turn error");
          resolve();
        }
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WebSocket error during phase 3"));
    };
  });

  // Allow any trailing session_status event right after turn_complete to persist
  await sleep(250);

  // Phase 4: Compare against canonical SQLite REST log
  const restRes = await fetch(`${BASE_URL}/api/sessions/${encodeURIComponent(session.id)}/events?after=0&limit=2000`);
  if (!restRes.ok) throw new Error(`GET /api/sessions/:id/events failed: ${restRes.status}`);
  const restData = (await restRes.json()) as { events: BridgeEvent[]; latestEventId: number };

  const allReceived = [...beforeDisconnect, ...replayedEvents, ...liveAfterReplay];
  const receivedIds = allReceived.map((e) => e.event_id);
  const seenSet = new Set<number>();
  const duplicates: number[] = [];
  let strictlyIncreasing = true;

  for (let i = 0; i < receivedIds.length; i += 1) {
    const id = receivedIds[i]!;
    if (seenSet.has(id)) duplicates.push(id);
    seenSet.add(id);
    if (i > 0 && id <= receivedIds[i - 1]!) {
      strictlyIncreasing = false;
    }
  }

  // Canonical SQLite slice up to the last event ID received (ignore trailing idle status after WS closed on turn_complete)
  const lastReceivedId = receivedIds[receivedIds.length - 1] ?? 0;
  const sqlUpToLast = restData.events.filter((e) => e.event_id <= lastReceivedId);
  const sqlIds = sqlUpToLast.map((e) => e.event_id);
  const missingIds = sqlIds.filter((id) => !seenSet.has(id));
  const extraIds = receivedIds.filter((id) => !sqlIds.includes(id));

  // Also check consecutive sequence gaps within this isolated session
  const gaps: Array<[number, number]> = [];
  for (let i = 1; i < receivedIds.length; i += 1) {
    const prev = receivedIds[i - 1]!;
    const curr = receivedIds[i]!;
    if (curr !== prev + 1) gaps.push([prev, curr]);
  }

  const userPromptCount = restData.events.filter((e) => e.type === "user_prompt").length;
  const updateTypeCounts: Record<string, number> = {};
  for (const ev of restData.events) {
    updateTypeCounts[ev.type] = (updateTypeCounts[ev.type] ?? 0) + 1;
  }

  const healthRes = await fetch(`${BASE_URL}/api/health`);
  const health = await healthRes.json();

  const report = {
    passed:
      sawTurnComplete &&
      !sawTurnError &&
      replayedEvents.length > 0 &&
      duplicates.length === 0 &&
      missingIds.length === 0 &&
      extraIds.length === 0 &&
      strictlyIncreasing &&
      userPromptCount === 1,
    sessionId: session.id,
    acpSessionId: session.acp_session_id,
    lastSeenBeforeDisconnect,
    eventsBeforeDisconnect: beforeDisconnect.length,
    replayedEvents: replayedEvents.length,
    liveEventsAfterReplay: liveAfterReplay.length,
    totalReceivedThroughTurnComplete: allReceived.length,
    totalPersistedInSqlite: restData.events.length,
    firstEventId: receivedIds[0] ?? null,
    lastEventId: lastReceivedId,
    strictlyIncreasing,
    duplicatesCount: duplicates.length,
    duplicates,
    missingFromSqlCount: missingIds.length,
    missingIds,
    extraIds,
    nonConsecutivePairs: gaps,
    userPromptCount,
    sawTurnComplete,
    sawTurnError,
    turnErrorMsg,
    replayCompleteInfo,
    eventTypeCounts: updateTypeCounts,
    bridgeHealthAfterTest: health,
  };

  await writeFile(OUT_FILE, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("\n=== TEST A: WS REPLAY REPORT ===");
  console.log(JSON.stringify(report, null, 2));

  if (!report.passed) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("[replay-test] FAILED:", err);
  process.exit(1);
});
