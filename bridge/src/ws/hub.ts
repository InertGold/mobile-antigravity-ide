import type { WSContext } from "hono/ws";
import type { EventStore } from "../db/store.ts";
import type {
  ActiveModelInfo,
  BridgeEvent,
  ExecutionMode,
  PermissionRequestPayload,
  SessionStatus,
  WsEventFrame,
  WsReplayCompleteFrame,
  WsServerFrame,
} from "../types.ts";

interface Subscriber {
  key: unknown;
  send: (raw: string) => void;
  close: (code?: number, reason?: string) => void;
  lastSentEventId: number;
}

function getSocketKey(ws: WSContext): unknown {
  return ws.raw ?? ws;
}

function safeSend(sub: Subscriber, frame: WsServerFrame): boolean {
  try {
    sub.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

export class WsHub {
  private readonly subscribersBySession = new Map<string, Map<unknown, Subscriber>>();

  constructor(private readonly store: EventStore) {}

  /**
   * Runs strictly synchronously (no await between SQLite SELECT and Map registration)
   * so no event can fall into a gap or be delivered twice during reconnect replay.
   */
  replayAndSubscribe(
    sessionId: string,
    ws: WSContext,
    lastEventId: number,
    status: SessionStatus,
    pendingPermissionRequestIds: string[],
    pendingPermissions: PermissionRequestPayload[] = [],
    model?: ActiveModelInfo | null,
    executionMode?: ExecutionMode
  ): { replayedCount: number; latestEventId: number } {
    const key = getSocketKey(ws);
    const sub: Subscriber = {
      key,
      send: (raw) => ws.send(raw),
      close: (code, reason) => ws.close(code, reason),
      lastSentEventId: lastEventId,
    };

    const missed = this.store.getEventsAfter(sessionId, lastEventId);
    for (const event of missed) {
      if (event.event_id <= sub.lastSentEventId) continue;
      const frame: WsEventFrame = {
        kind: "event",
        event_id: event.event_id,
        session_id: event.session_id,
        type: event.type,
        payload: event.payload,
        created_at: event.created_at,
      };
      if (!safeSend(sub, frame)) {
        return { replayedCount: 0, latestEventId: sub.lastSentEventId };
      }
      sub.lastSentEventId = event.event_id;
    }

    const latestEventId =
      missed.length > 0
        ? (missed[missed.length - 1]?.event_id ?? lastEventId)
        : Math.max(lastEventId, this.store.getLatestEventId(sessionId));

    const effectivePendingIds =
      pendingPermissions.length > 0
        ? pendingPermissions.map((p) => p.requestId)
        : pendingPermissionRequestIds;
    const effectiveStatus: SessionStatus =
      pendingPermissions.length > 0
        ? "awaiting_approval"
        : status === "awaiting_approval"
          ? "idle"
          : status;

    const replayDone: WsReplayCompleteFrame = {
      kind: "replay_complete",
      sessionId,
      lastEventId,
      latestEventId,
      replayedCount: missed.length,
      status: effectiveStatus,
      pendingPermissionRequestIds: effectivePendingIds,
      pendingPermissions,
      ...(model ? { model } : {}),
      ...(executionMode ? { executionMode } : {}),
    };

    if (!safeSend(sub, replayDone)) {
      return { replayedCount: missed.length, latestEventId };
    }

    let bucket = this.subscribersBySession.get(sessionId);
    if (!bucket) {
      bucket = new Map();
      this.subscribersBySession.set(sessionId, bucket);
    }
    bucket.set(key, sub);

    return { replayedCount: missed.length, latestEventId };
  }

  unsubscribe(sessionId: string, ws: WSContext): void {
    const bucket = this.subscribersBySession.get(sessionId);
    if (!bucket) return;
    bucket.delete(getSocketKey(ws));
    if (bucket.size === 0) {
      this.subscribersBySession.delete(sessionId);
    }
  }

  broadcast(event: BridgeEvent): void {
    const bucket = this.subscribersBySession.get(event.session_id);
    if (!bucket || bucket.size === 0) return;

    const frame: WsEventFrame = {
      kind: "event",
      event_id: event.event_id,
      session_id: event.session_id,
      type: event.type,
      payload: event.payload,
      created_at: event.created_at,
    };
    const encoded = JSON.stringify(frame);

    const deadKeys: unknown[] = [];
    for (const [key, sub] of bucket.entries()) {
      // Defense-in-depth invariant: never send duplicate or out-of-order event_id
      if (event.event_id <= sub.lastSentEventId) continue;
      try {
        sub.send(encoded);
        sub.lastSentEventId = event.event_id;
      } catch {
        deadKeys.push(key);
      }
    }

    for (const key of deadKeys) {
      bucket.delete(key);
    }
    if (bucket.size === 0) {
      this.subscribersBySession.delete(event.session_id);
    }
  }

  sendDirect(ws: WSContext, frame: WsServerFrame): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // Socket already closed
    }
  }

  getConnectedCount(sessionId?: string): number {
    if (sessionId) {
      return this.subscribersBySession.get(sessionId)?.size ?? 0;
    }
    let total = 0;
    for (const bucket of this.subscribersBySession.values()) {
      total += bucket.size;
    }
    return total;
  }

  closeSession(sessionId: string, code = 1001, reason = "Session closed"): void {
    const bucket = this.subscribersBySession.get(sessionId);
    if (!bucket) return;
    for (const sub of bucket.values()) {
      try {
        sub.close(code, reason);
      } catch {
        // ignore close errors
      }
    }
    this.subscribersBySession.delete(sessionId);
  }

  closeAll(code = 1001, reason = "Server shutting down"): void {
    for (const bucket of this.subscribersBySession.values()) {
      for (const sub of bucket.values()) {
        try {
          sub.close(code, reason);
        } catch {
          // ignore close errors
        }
      }
    }
    this.subscribersBySession.clear();
  }
}
