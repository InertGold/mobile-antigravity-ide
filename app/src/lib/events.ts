import type {
  BridgeEvent,
  CheckpointRecord,
  FileDiffItem,
  PermissionOption,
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
  resolvedPermissionIds: string[];
  diffs: FileDiffItem[];
}

export interface PermissionActionButton {
  optionId: string;
  label: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "other";
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function normalizeOptionKind(rawKind: unknown, name: string, optionId: string): string {
  const k = typeof rawKind === "string" ? rawKind.trim().toLowerCase() : "";
  if (k === "allow_once" || k === "allow_always" || k === "reject_once" || k === "reject_always") {
    return k;
  }
  if (k === "allow" || k === "approve" || k === "approve_once" || k === "yes") return "allow_once";
  if (k === "allow_session" || k === "always_allow" || k === "approve_always") return "allow_always";
  if (k === "deny" || k === "reject" || k === "cancel" || k === "no") return "reject_once";
  if (k === "deny_always" || k === "never") return "reject_always";

  const hint = `${name} ${optionId}`.toLowerCase();
  if (hint.includes("always") || hint.includes("session")) {
    return hint.includes("deny") || hint.includes("reject") ? "reject_always" : "allow_always";
  }
  if (hint.includes("deny") || hint.includes("reject") || hint.includes("cancel") || hint.includes("decline")) {
    return "reject_once";
  }
  if (hint.includes("allow") || hint.includes("approve") || hint.includes("accept") || hint.includes("run")) {
    return "allow_once";
  }
  return k || "other";
}

function normalizeOptionsList(rawOptions: unknown): PermissionOption[] {
  if (!Array.isArray(rawOptions)) return [];
  const out: PermissionOption[] = [];
  for (const rawItem of rawOptions) {
    const rec = asRecord(rawItem);
    if (!rec) continue;
    const optionId =
      (typeof rec.optionId === "string" && rec.optionId.trim()) ||
      (typeof rec.id === "string" && rec.id.trim()) ||
      "";
    if (!optionId) continue;
    const name =
      (typeof rec.name === "string" && rec.name.trim()) ||
      (typeof rec.label === "string" && rec.label.trim()) ||
      (typeof rec.title === "string" && rec.title.trim()) ||
      optionId;
    const kind = normalizeOptionKind(rec.kind ?? rec.action, name, optionId);
    out.push({
      optionId,
      name,
      kind,
      _meta: asRecord(rec._meta) ?? null,
    });
  }
  return out;
}

/**
 * Defensively parses ACP / bridge permission request payloads (including variant shapes,
 * JSON-encoded rawInput, IsDaemon flags, and missing/renamed option fields).
 */
export function normalizePermissionRequest(
  raw: unknown,
  fallbackSessionId = "",
  toolFallback?: ToolCallItem | null
): PermissionRequestPayload | null {
  const root = asRecord(raw);
  if (!root) return null;

  const requestId =
    (typeof root.requestId === "string" && root.requestId.trim()) ||
    (typeof root.request_id === "string" && root.request_id.trim()) ||
    "";
  if (!requestId) return null;

  const rawParams = asRecord(root.rawParams);
  const rawToolCall =
    asRecord(root.toolCall) ??
    asRecord(root.tool_call) ??
    asRecord(rawParams?.toolCall) ??
    asRecord(rawParams?.tool_call) ??
    null;

  const rawInputObj = asRecord(rawToolCall?.rawInput) ?? asRecord(toolFallback?.rawInput);
  const rawInputStr =
    (typeof rawToolCall?.rawInput === "string" && rawToolCall.rawInput.trim()) ||
    (typeof toolFallback?.rawInput === "string" && toolFallback.rawInput.trim()) ||
    null;

  const toolCallId =
    (typeof root.toolCallId === "string" && root.toolCallId) ||
    (typeof rawToolCall?.toolCallId === "string" && rawToolCall.toolCallId) ||
    (typeof rawToolCall?.id === "string" && rawToolCall.id) ||
    toolFallback?.toolCallId ||
    null;

  const title =
    (typeof root.title === "string" && root.title.trim()) ||
    (typeof rawToolCall?.title === "string" && rawToolCall.title.trim()) ||
    (typeof rawToolCall?.name === "string" && rawToolCall.name.trim()) ||
    toolFallback?.title ||
    toolFallback?.name ||
    null;

  const command =
    (typeof root.command === "string" && root.command.trim()) ||
    (typeof rawInputObj?.CommandLine === "string" && rawInputObj.CommandLine.trim()) ||
    (typeof rawInputObj?.command === "string" && rawInputObj.command.trim()) ||
    (typeof rawInputObj?.Command === "string" && rawInputObj.Command.trim()) ||
    (typeof rawInputObj?.cmd === "string" && rawInputObj.cmd.trim()) ||
    rawInputStr ||
    null;

  const isDaemon =
    root.isDaemon === true ||
    rawInputObj?.IsDaemon === true ||
    rawInputObj?.isDaemon === true ||
    rawInputObj?.daemon === true;

  const options = normalizeOptionsList(root.options ?? rawParams?.options);

  const acpRequestIdRaw = root.acpRequestId ?? root.acp_request_id;
  const acpRequestId =
    typeof acpRequestIdRaw === "string" || typeof acpRequestIdRaw === "number"
      ? acpRequestIdRaw
      : null;

  return {
    requestId,
    acpRequestId,
    sessionId:
      (typeof root.sessionId === "string" && root.sessionId) ||
      (typeof root.session_id === "string" && root.session_id) ||
      fallbackSessionId,
    acpSessionId:
      (typeof root.acpSessionId === "string" && root.acpSessionId) ||
      (typeof rawParams?.sessionId === "string" && rawParams.sessionId) ||
      "",
    toolCallId,
    title,
    command,
    isDaemon,
    toolCall: rawToolCall
      ? {
          toolCallId: toolCallId ?? undefined,
          kind: typeof rawToolCall.kind === "string" ? rawToolCall.kind : toolFallback?.kind,
          status: typeof rawToolCall.status === "string" ? rawToolCall.status : toolFallback?.status,
          title: title ?? undefined,
          name: typeof rawToolCall.name === "string" ? rawToolCall.name : toolFallback?.name,
          rawInput: rawInputObj ?? rawInputStr ?? undefined,
        }
      : toolFallback
        ? {
            toolCallId: toolFallback.toolCallId,
            kind: toolFallback.kind,
            status: toolFallback.status,
            title: toolFallback.title,
            name: toolFallback.name,
            rawInput: rawInputObj ?? rawInputStr ?? undefined,
          }
        : null,
    options,
    _meta: asRecord(root._meta) ?? null,
    expiresAt: typeof root.expiresAt === "string" ? root.expiresAt : "",
    rawParams: root.rawParams ?? null,
  };
}

/**
 * Classifies raw ACP options into crisp mobile action buttons:
 * Allow, Allow for Session (only if offered by ACP), and Deny (always present).
 */
export function classifyPermissionActions(
  rawOptions: PermissionOption[] | undefined | null
): PermissionActionButton[] {
  const options = Array.isArray(rawOptions) ? rawOptions : [];
  const allowOnce = options.find((o) => o.kind === "allow_once");
  const allowAlways = options.find((o) => o.kind === "allow_always");
  const rejectOnce =
    options.find((o) => o.kind === "reject_once") ??
    options.find((o) => o.kind === "reject_always");

  const used = new Set<string>();
  const buttons: PermissionActionButton[] = [];

  if (allowOnce) {
    used.add(allowOnce.optionId);
    buttons.push({
      optionId: allowOnce.optionId,
      label: "Allow",
      kind: "allow_once",
    });
  }
  if (allowAlways) {
    used.add(allowAlways.optionId);
    buttons.push({
      optionId: allowAlways.optionId,
      label: "Allow for Session",
      kind: "allow_always",
    });
  }
  if (rejectOnce) {
    used.add(rejectOnce.optionId);
    buttons.push({
      optionId: rejectOnce.optionId,
      label: "Deny",
      kind: rejectOnce.kind === "reject_always" ? "reject_always" : "reject_once",
    });
  }

  // Surface any extra unrecognized ACP options without losing them
  for (const opt of options) {
    if (used.has(opt.optionId)) continue;
    buttons.push({
      optionId: opt.optionId,
      label: opt.name || opt.optionId,
      kind: "other",
    });
  }

  // Never render an approval bar without a Deny/Cancel escape hatch
  if (!buttons.some((b) => b.kind === "reject_once" || b.kind === "reject_always")) {
    buttons.push({
      optionId: "cancelled",
      label: "Deny",
      kind: "reject_once",
    });
  }

  return buttons;
}

/**
 * Merges pending permission requests derived from event history with authoritative
 * bridge snapshots (from replay_complete or GET /api/sessions/:id).
 */
export function mergePendingPermissions(
  derived: PermissionRequestPayload[],
  snapshot: PermissionRequestPayload[],
  resolvedIds: string[] = []
): PermissionRequestPayload[] {
  const resolved = new Set(resolvedIds);
  const byId = new Map<string, PermissionRequestPayload>();

  for (const req of derived) {
    if (!req?.requestId || resolved.has(req.requestId)) continue;
    byId.set(req.requestId, req);
  }
  for (const req of snapshot) {
    if (!req?.requestId || resolved.has(req.requestId)) continue;
    const prev = byId.get(req.requestId);
    if (!prev) {
      byId.set(req.requestId, req);
    } else {
      byId.set(req.requestId, {
        ...prev,
        ...req,
        title: req.title || prev.title || null,
        command: req.command || prev.command || null,
        isDaemon: Boolean(req.isDaemon || prev.isDaemon),
        options: req.options.length > 0 ? req.options : prev.options,
        toolCall: req.toolCall ?? prev.toolCall,
      });
    }
  }

  return Array.from(byId.values());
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
        const raw = asRecord(evt.payload);
        const rawTc = asRecord(raw?.toolCall) ?? asRecord(raw?.tool_call);
        const tcId =
          (typeof raw?.toolCallId === "string" && raw.toolCallId) ||
          (typeof rawTc?.toolCallId === "string" && rawTc.toolCallId) ||
          null;
        const fallbackTool = tcId ? toolsById.get(tcId) ?? null : null;
        const payload = normalizePermissionRequest(evt.payload, evt.session_id, fallbackTool);
        if (payload?.requestId) {
          // Do not permanently blacklist reused requestIds from earlier turns/restarts;
          // events are ordered chronologically by event_id so later permission_resolved clears it.
          resolvedIds.delete(payload.requestId);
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
        pendingById.clear();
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
        pendingById.clear();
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
    resolvedPermissionIds: Array.from(resolvedIds),
    diffs,
  };
}

const GENERIC_SESSION_TITLE_RE = /^session\s+[0-9a-f]{4,}$/i;

export function isGenericChatTitle(title: string | null | undefined): boolean {
  const trimmed = title?.trim();
  if (!trimmed) return true;
  if (/^new chat$/i.test(trimmed)) return true;
  return GENERIC_SESSION_TITLE_RE.test(trimmed);
}

/**
 * Derives a compact chat thread title from the user's first prompt.
 * Takes the first non-empty line, collapses whitespace, and trims cleanly with "…".
 */
export function deriveChatTitle(rawText: string, maxLen = 38): string {
  const lines = rawText.split(/\r?\n/);
  let firstLine = "";
  for (const line of lines) {
    const cleaned = line
      .replace(/^\s*#+\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    firstLine = cleaned;
    break;
  }
  if (!firstLine) return "";
  if (firstLine.length <= maxLen) return firstLine;
  const slice = firstLine.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 18 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:\-]+$/, "").trim()}…`;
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
