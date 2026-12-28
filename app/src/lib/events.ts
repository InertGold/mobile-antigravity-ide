import type {
  BridgeEvent,
  CheckpointRecord,
  FileDiffItem,
  PermissionRequestPayload,
  PermissionResolvedPayload,
  SessionRewoundPayload,
} from "../types.ts";

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  name?: string;
  kind?: string;
  status: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  contentTexts: string[];
  diffs: FileDiffItem[];
  eventId: number;
  createdAt: number;
}

export type ChatItem =
  | { id: string; kind: "user"; text: string; createdAt: number; eventId: number }
  | { id: string; kind: "thought"; text: string; createdAt: number; eventId: number }
  | { id: string; kind: "assistant"; text: string; createdAt: number; eventId: number }
  | { id: string; kind: "tool"; tool: ToolCallItem }
  | {
      id: string;
      kind: "permission_resolved";
      payload: PermissionResolvedPayload;
      createdAt: number;
      eventId: number;
    }
  | {
      id: string;
      kind: "turn_complete";
      stopReason?: string;
      durationMs?: number;
      checkpoint?: CheckpointRecord;
      createdAt: number;
      eventId: number;
    }
  | {
      id: string;
      kind: "rewound";
      payload: SessionRewoundPayload;
      createdAt: number;
      eventId: number;
    }
  | {
      id: string;
      kind: "error";
      message: string;
      createdAt: number;
      eventId: number;
    };

export interface DerivedSessionView {
  items: ChatItem[];
  pendingPermissions: PermissionRequestPayload[];
  diffs: FileDiffItem[];
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function extractChunkText(payload: unknown): string {
  const root = asRecord(payload);
  const update = asRecord(root?.update) ?? root;
  const content = asRecord(update?.content);
  if (typeof content?.text === "string") return content.text;
  if (typeof update?.text === "string") return update.text;
  return "";
}

function extractToolUpdate(payload: unknown): Record<string, unknown> | null {
  const root = asRecord(payload);
  return asRecord(root?.update) ?? root;
}

function extractDiffsFromToolUpdate(
  update: Record<string, unknown>,
  toolCallId: string,
  eventId: number,
  createdAt: number
): FileDiffItem[] {
  const diffs: FileDiffItem[] = [];
  const title = typeof update.title === "string" ? update.title : undefined;

  // 1. Standard ACP content[].type === "diff"
  if (Array.isArray(update.content)) {
    update.content.forEach((rawItem, idx) => {
      const item = asRecord(rawItem);
      if (!item || item.type !== "diff") return;
      const path = typeof item.path === "string" ? item.path : "";
      const oldText = typeof item.oldText === "string" ? item.oldText : "";
      const newText = typeof item.newText === "string" ? item.newText : "";
      if (!path && oldText === newText) return;
      diffs.push({
        id: `${toolCallId}:${eventId}:diff:${idx}`,
        toolCallId,
        path: path || title || "untitled",
        oldText,
        newText,
        title,
        timestamp: createdAt,
        eventId,
      });
    });
  }

  // 2. Fallback: extract diff from rawInput if agent sent edit/write tool fields without content diff block
  if (diffs.length === 0) {
    const rawInput = asRecord(update.rawInput);
    if (rawInput) {
      const path =
        (typeof rawInput.Path === "string" && rawInput.Path) ||
        (typeof rawInput.TargetFile === "string" && rawInput.TargetFile) ||
        (typeof rawInput.path === "string" && rawInput.path) ||
        (typeof rawInput.file_path === "string" && rawInput.file_path) ||
        "";
      if (typeof rawInput.oldText === "string" && typeof rawInput.newText === "string") {
        diffs.push({
          id: `${toolCallId}:${eventId}:raw`,
          toolCallId,
          path: path || title || "untitled",
          oldText: rawInput.oldText,
          newText: rawInput.newText,
          title,
          timestamp: createdAt,
          eventId,
        });
      } else if (
        typeof rawInput.TargetContent === "string" &&
        typeof rawInput.ReplacementContent === "string"
      ) {
        diffs.push({
          id: `${toolCallId}:${eventId}:raw`,
          toolCallId,
          path: path || title || "untitled",
          oldText: rawInput.TargetContent,
          newText: rawInput.ReplacementContent,
          title,
          timestamp: createdAt,
          eventId,
        });
      } else if (typeof rawInput.CodeContent === "string" && path) {
        diffs.push({
          id: `${toolCallId}:${eventId}:write`,
          toolCallId,
          path,
          oldText: "",
          newText: rawInput.CodeContent,
          title,
          timestamp: createdAt,
          eventId,
        });
      } else if (typeof rawInput.Content === "string" && path) {
        diffs.push({
          id: `${toolCallId}:${eventId}:write`,
          toolCallId,
          path,
          oldText: "",
          newText: rawInput.Content,
          title,
          timestamp: createdAt,
          eventId,
        });
      }
    }
  }

  return diffs;
}

function extractContentTexts(update: Record<string, unknown>): string[] {
  const texts: string[] = [];
  if (!Array.isArray(update.content)) return texts;
  for (const rawItem of update.content) {
    const item = asRecord(rawItem);
    if (!item || item.type !== "content") continue;
    const inner = asRecord(item.content);
    if (inner?.type === "text" && typeof inner.text === "string" && inner.text.length > 0) {
      texts.push(inner.text);
    }
  }
  return texts;
}

/**
 * Normalizes a diff file path to project-relative path if possible
 * so "Open in Code" works smoothly even when ACP emits absolute paths.
 */
export function normalizeToRelativePath(rawPath: string, projectPath: string | null): string {
  const cleaned = rawPath.replace(/\\/g, "/");
  if (!projectPath) return cleaned.replace(/^\/+/, "");
  const normRoot = projectPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (cleaned.startsWith(`${normRoot}/`)) {
    return cleaned.slice(normRoot.length + 1);
  }
  return cleaned;
}

export function deriveSessionView(events: BridgeEvent[]): DerivedSessionView {
  const items: ChatItem[] = [];
  const toolsById = new Map<string, ToolCallItem>();
  const pendingById = new Map<string, PermissionRequestPayload>();
  const resolvedIds = new Set<string>();
  const latestDiffByPathAndTool = new Map<string, FileDiffItem>();
  let currentTurnCheckpoint: CheckpointRecord | undefined;

  for (const evt of events) {
    switch (evt.type) {
      case "checkpoint_created": {
        const p = asRecord(evt.payload);
        if (p && typeof p.checkpointId === "string" && typeof p.commitHash === "string") {
          currentTurnCheckpoint = {
            checkpointId: p.checkpointId,
            sessionId: typeof p.sessionId === "string" ? p.sessionId : evt.session_id,
            project: typeof p.project === "string" ? p.project : "",
            projectId: typeof p.projectId === "string" ? p.projectId : "",
            commitHash: p.commitHash,
            promptPreview: typeof p.promptPreview === "string" ? p.promptPreview : "",
            createdAt: typeof p.createdAt === "number" ? p.createdAt : evt.created_at,
          };
        }
        break;
      }

      case "session_rewound": {
        const p = evt.payload as SessionRewoundPayload;
        if (p && typeof p.checkpointId === "string") {
          items.push({
            id: `rw-${evt.event_id}`,
            kind: "rewound",
            payload: p,
            createdAt: evt.created_at,
            eventId: evt.event_id,
          });
        }
        break;
      }

      case "user_prompt": {
        const p = asRecord(evt.payload);
        const text = typeof p?.text === "string" ? p.text : "";
        items.push({
          id: `u-${evt.event_id}`,
          kind: "user",
          text,
          createdAt: evt.created_at,
          eventId: evt.event_id,
        });
        break;
      }

      case "agent_thought_chunk": {
        const text = extractChunkText(evt.payload);
        if (!text) break;
        const last = items[items.length - 1];
        if (last?.kind === "thought") {
          last.text += text;
        } else {
          items.push({
            id: `th-${evt.event_id}`,
            kind: "thought",
            text,
            createdAt: evt.created_at,
            eventId: evt.event_id,
          });
        }
        break;
      }

      case "agent_message_chunk": {
        const text = extractChunkText(evt.payload);
        if (!text) break;
        const last = items[items.length - 1];
        if (last?.kind === "assistant") {
          last.text += text;
        } else {
          items.push({
            id: `a-${evt.event_id}`,
            kind: "assistant",
            text,
            createdAt: evt.created_at,
            eventId: evt.event_id,
          });
        }
        break;
      }

      case "tool_call":
      case "tool_call_update": {
        const update = extractToolUpdate(evt.payload);
        if (!update) break;
        const toolCallId =
          typeof update.toolCallId === "string" ? update.toolCallId : `tool-${evt.event_id}`;
        let tool = toolsById.get(toolCallId);
        if (!tool) {
          tool = {
            toolCallId,
            title:
              (typeof update.title === "string" && update.title) ||
              (typeof update.name === "string" && update.name) ||
              "Tool call",
            name: typeof update.name === "string" ? update.name : undefined,
            kind: typeof update.kind === "string" ? update.kind : undefined,
            status: typeof update.status === "string" ? update.status : "in_progress",
            rawInput: update.rawInput,
            rawOutput: update.rawOutput,
            contentTexts: [],
            diffs: [],
            eventId: evt.event_id,
            createdAt: evt.created_at,
          };
          toolsById.set(toolCallId, tool);
          items.push({ id: `tc-${toolCallId}`, kind: "tool", tool });
        } else {
          if (typeof update.title === "string" && update.title) tool.title = update.title;
          if (typeof update.name === "string" && update.name) tool.name = update.name;
          if (typeof update.kind === "string" && update.kind) tool.kind = update.kind;
          if (typeof update.status === "string" && update.status) tool.status = update.status;
          if (update.rawInput !== undefined) tool.rawInput = update.rawInput;
          if (update.rawOutput !== undefined) tool.rawOutput = update.rawOutput;
        }

        const texts = extractContentTexts(update);
        if (texts.length > 0) {
          tool.contentTexts = texts;
        }

        const diffs = extractDiffsFromToolUpdate(update, toolCallId, evt.event_id, evt.created_at);
        if (diffs.length > 0) {
          tool.diffs = diffs;
          for (const diff of diffs) {
            latestDiffByPathAndTool.set(`${toolCallId}:${diff.path}`, diff);
          }
        }
        break;
      }

      case "session/request_permission": {
        const payload = evt.payload as PermissionRequestPayload;
        if (payload?.requestId && !resolvedIds.has(payload.requestId)) {
          pendingById.set(payload.requestId, payload);
        }
        break;
      }

      case "permission_resolved": {
        const payload = evt.payload as PermissionResolvedPayload;
        if (payload?.requestId) {
          resolvedIds.add(payload.requestId);
          pendingById.delete(payload.requestId);
          items.push({
            id: `pr-${evt.event_id}`,
            kind: "permission_resolved",
            payload,
            createdAt: evt.created_at,
            eventId: evt.event_id,
          });
        }
        break;
      }

      case "turn_complete": {
        const p = asRecord(evt.payload);
        items.push({
          id: `done-${evt.event_id}`,
          kind: "turn_complete",
          stopReason: typeof p?.stopReason === "string" ? p.stopReason : undefined,
          durationMs: typeof p?.durationMs === "number" ? p.durationMs : undefined,
          checkpoint: currentTurnCheckpoint,
          createdAt: evt.created_at,
          eventId: evt.event_id,
        });
        currentTurnCheckpoint = undefined;
        break;
      }

      case "turn_error": {
        const p = asRecord(evt.payload);
        items.push({
          id: `err-${evt.event_id}`,
          kind: "error",
          message: typeof p?.message === "string" ? p.message : "Turn failed",
          createdAt: evt.created_at,
          eventId: evt.event_id,
        });
        currentTurnCheckpoint = undefined;
        break;
      }

      default:
        break;
    }
  }

  // Deduplicate diffs by path keeping latest event first
  const diffs = Array.from(latestDiffByPathAndTool.values()).sort(
    (a, b) => b.eventId - a.eventId
  );

  return {
    items,
    pendingPermissions: Array.from(pendingById.values()),
    diffs,
  };
}

export function computeLineStats(oldText: string, newText: string): { added: number; removed: number } {
  const oldLines = oldText.length === 0 ? [] : oldText.split("\n");
  const newLines = newText.length === 0 ? [] : newText.split("\n");
  const oldSet = new Map<string, number>();
  for (const line of oldLines) oldSet.set(line, (oldSet.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of newLines) {
    const count = oldSet.get(line) ?? 0;
    if (count > 0) {
      common += 1;
      oldSet.set(line, count - 1);
    }
  }
  return {
    added: Math.max(0, newLines.length - common),
    removed: Math.max(0, oldLines.length - common),
  };
}
