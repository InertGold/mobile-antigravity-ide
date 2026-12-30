import * as acp from "@agentclientprotocol/sdk";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readConfiguredModelFromSettings } from "../cli/agy-cli.ts";
import {
  mergeModelCatalog,
  normalizeEffortLabel,
  normalizeEffortValue,
  parseModelDisplay,
  resolveModelSelection,
} from "../cli/model-catalog.ts";
import { childEnvWithoutPort, redactSensitive, type BridgeConfig } from "../config.ts";
import { deriveChatTitle, isGenericChatTitle, type EventStore } from "../db/store.ts";
import { resolveProjectDir } from "../fs/jail.ts";
import type { ShadowCheckpointManager } from "../git/checkpoints.ts";
import { classifyAutoApproval } from "./command-safety.ts";
import type {
  ActiveModelInfo,
  BridgeEvent,
  ExecutionMode,
  ModelGroup,
  ModelOption,
  PermissionRequestPayload,
  PermissionResolvedPayload,
  SessionRecord,
  SessionRewoundPayload,
  SessionStatus,
} from "../types.ts";
import type { WsHub } from "../ws/hub.ts";

const SETTING_EXECUTION_MODE = "execution_mode";
const SETTING_PREFERRED_MODEL = "preferred_model";

interface PreferredModelSetting {
  baseId: string;
  effortValue: string | null;
  compositeId: string | null;
}

function parseExecutionMode(raw: string | null | undefined): ExecutionMode {
  if (raw === "auto" || raw === "always-proceed" || raw === "default") return raw;
  return "default";
}

function acpModeForExecutionMode(mode: ExecutionMode): string {
  return mode === "default" ? "default" : "accept-edits";
}

function pickAllowOption(
  options: PermissionRequestPayload["options"]
): PermissionRequestPayload["options"][number] | null {
  return (
    options.find((o) => o.kind === "allow_once") ??
    options.find((o) => o.kind === "allow_always") ??
    null
  );
}

interface PendingPermissionEntry {
  requestId: string;
  sessionId: string;
  acpRequestId: string | number | null;
  toolCallId: string | null;
  title: string | null;
  command: string | null;
  isDaemon: boolean;
  options: PermissionRequestPayload["options"];
  payload: PermissionRequestPayload;
  settled: boolean;
  timer: Timer;
  cleanupAbort: () => void;
  settle: (
    outcome: acp.RequestPermissionOutcome,
    selectedKind: string | null,
    reason: PermissionResolvedPayload["reason"]
  ) => void;
}

interface ManagedSession {
  sessionId: string;
  projectId: string;
  projectPath: string;
  proc: ReturnType<typeof Bun.spawn>;
  ctx: acp.ClientContext;
  acpSessionId: string;
  stderrLines: string[];
  activeTurn: boolean;
  status: SessionStatus;
  promptCount: number;
  consecutiveErrors: number;
  circuitOpenUntilMs: number;
  lastToolCalls: Map<string, Record<string, unknown>>;
  pendingPermissions: Map<string, PendingPermissionEntry>;
  activeModel: ActiveModelInfo;
  availableModels: ModelOption[];
  modelGroups: ModelGroup[];
  resolveShutdown: () => void;
  connectionPromise: Promise<void>;
  closing: boolean;
}

interface SpawnedStream {
  proc: ReturnType<typeof Bun.spawn>;
  stream: acp.Stream;
  stderrLines: string[];
}

export class BridgeSessionError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "BridgeSessionError";
    this.code = code;
    this.status = status;
  }
}

function getProcessRssBytes(pid: number): number | null {
  try {
    const text = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(text);
    return match?.[1] ? Number(match[1]) * 1024 : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: Timer | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms during ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function normalizeAcpRequestId(id: acp.JsonRpcId | undefined): string | number | null {
  if (typeof id === "string" || typeof id === "number") return id;
  return null;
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

function normalizePermissionOptionKind(rawKind: unknown, name: string, optionId: string): string {
  const k = typeof rawKind === "string" ? rawKind.trim().toLowerCase() : "";
  if (k === "allow_once" || k === "allow_always" || k === "reject_once" || k === "reject_always") {
    return k;
  }
  if (k === "allow" || k === "approve" || k === "approve_once" || k === "yes") return "allow_once";
  if (k === "allow_session" || k === "always_allow" || k === "approve_always") return "allow_always";
  if (k === "deny" || k === "reject" || k === "cancel" || k === "no") return "reject_once";
  if (k === "deny_always" || k === "never") return "reject_always";

  const hint = `${name} ${optionId}`.toLowerCase();
  if (hint.includes("always") || hint.includes("session")) return hint.includes("deny") || hint.includes("reject") ? "reject_always" : "allow_always";
  if (hint.includes("deny") || hint.includes("reject") || hint.includes("cancel") || hint.includes("decline")) return "reject_once";
  if (hint.includes("allow") || hint.includes("approve") || hint.includes("accept") || hint.includes("run")) return "allow_once";
  return k || "other";
}

function normalizePermissionOptions(rawOptions: unknown): PermissionRequestPayload["options"] {
  if (!Array.isArray(rawOptions)) return [];
  const normalized: PermissionRequestPayload["options"] = [];
  for (const item of rawOptions) {
    const rec = asRecord(item);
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
    const kind = normalizePermissionOptionKind(rec.kind ?? rec.action, name, optionId);
    normalized.push({
      optionId,
      name,
      kind,
      _meta: asRecord(rec._meta) ?? null,
    });
  }
  return normalized;
}

function extractPermissionToolSummary(
  rawToolCall: unknown,
  cachedToolCall?: Record<string, unknown> | null
): {
  toolCallId: string | null;
  title: string | null;
  command: string | null;
  isDaemon: boolean;
  mergedToolCall: Record<string, unknown> | null;
} {
  const incoming = asRecord(rawToolCall);
  const incomingRawInput = asRecord(incoming?.rawInput);
  const cachedRawInput = asRecord(cachedToolCall?.rawInput);
  const mergedRawInput =
    cachedRawInput || incomingRawInput
      ? { ...(cachedRawInput ?? {}), ...(incomingRawInput ?? {}) }
      : undefined;

  const mergedToolCall: Record<string, unknown> | null =
    incoming || cachedToolCall
      ? {
          ...(cachedToolCall ?? {}),
          ...(incoming ?? {}),
          ...(mergedRawInput ? { rawInput: mergedRawInput } : {}),
        }
      : null;

  const toolCallId =
    (typeof incoming?.toolCallId === "string" && incoming.toolCallId) ||
    (typeof incoming?.id === "string" && incoming.id) ||
    (typeof cachedToolCall?.toolCallId === "string" && cachedToolCall.toolCallId) ||
    null;

  const title =
    (typeof mergedToolCall?.title === "string" && mergedToolCall.title.trim()) ||
    (typeof mergedToolCall?.name === "string" && mergedToolCall.name.trim()) ||
    (typeof mergedToolCall?.kind === "string" && mergedToolCall.kind.trim()) ||
    null;

  const command =
    (typeof mergedRawInput?.CommandLine === "string" && mergedRawInput.CommandLine.trim()) ||
    (typeof mergedRawInput?.command === "string" && mergedRawInput.command.trim()) ||
    (typeof mergedRawInput?.Command === "string" && mergedRawInput.Command.trim()) ||
    (typeof mergedRawInput?.cmd === "string" && mergedRawInput.cmd.trim()) ||
    (typeof incoming?.rawInput === "string" && incoming.rawInput.trim()) ||
    (typeof cachedToolCall?.rawInput === "string" && cachedToolCall.rawInput.trim()) ||
    null;

  const isDaemon =
    mergedRawInput?.IsDaemon === true ||
    mergedRawInput?.isDaemon === true ||
    mergedRawInput?.daemon === true;

  return { toolCallId, title, command, isDaemon, mergedToolCall };
}

function extractModelMetadata(
  response: unknown,
  existingGroups: ModelGroup[] = [],
  previousActive?: ActiveModelInfo | null
): {
  activeModel: ActiveModelInfo | null;
  availableModels: ModelOption[];
  modelGroups: ModelGroup[];
} {
  const root = asRecord(response);
  if (!root) {
    return { activeModel: null, availableModels: [], modelGroups: existingGroups };
  }

  const flatModels: ModelOption[] = [];
  const configModels: Array<{ value: string; name: string }> = [];
  const thoughtLevels: Array<{ value: string; name: string }> = [];
  const seenFlat = new Set<string>();
  let currentModelId: string | null = null;
  let currentModelLabel: string | null = null;
  let currentEffortValue: string | null = null;

  const modelsObj = asRecord(root.models);
  if (modelsObj) {
    if (typeof modelsObj.currentModelId === "string" && modelsObj.currentModelId.trim()) {
      currentModelId = modelsObj.currentModelId.trim();
    }
    const rawList = Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels : [];
    for (const item of rawList) {
      const rec = asRecord(item);
      if (!rec) continue;
      const id =
        (typeof rec.modelId === "string" && rec.modelId.trim()) ||
        (typeof rec.id === "string" && rec.id.trim()) ||
        "";
      if (!id || seenFlat.has(id)) continue;
      seenFlat.add(id);
      const rawName = (typeof rec.name === "string" && rec.name.trim()) || id;
      const parsed = parseModelDisplay(id, rawName);
      flatModels.push({
        id,
        name: parsed.label,
        family: parsed.family ?? parsed.label,
        effort: parsed.effort,
      });
      if (currentModelId && id === currentModelId) {
        currentModelLabel = parsed.label;
      }
    }
  }

  const configOptions = Array.isArray(root.configOptions) ? root.configOptions : [];
  for (const rawOpt of configOptions) {
    const opt = asRecord(rawOpt);
    if (!opt) continue;
    const cat = typeof opt.category === "string" ? opt.category.toLowerCase() : "";
    const optId = typeof opt.id === "string" ? opt.id.toLowerCase() : "";
    const currentVal = typeof opt.currentValue === "string" ? opt.currentValue.trim() : "";

    if (cat === "model" || optId === "model") {
      if (currentVal && !currentModelId) currentModelId = currentVal;
      const opts = Array.isArray(opt.options) ? opt.options : [];
      for (const choice of opts) {
        const cRec = asRecord(choice);
        if (!cRec) continue;
        const val = typeof cRec.value === "string" ? cRec.value.trim() : "";
        if (!val) continue;
        const name = typeof cRec.name === "string" && cRec.name.trim() ? cRec.name.trim() : val;
        configModels.push({ value: val, name });
        if (currentModelId && val === currentModelId && !currentModelLabel) {
          currentModelLabel = name;
        }
      }
    } else if (
      cat === "thought_level" ||
      optId === "effort" ||
      optId === "thought_level" ||
      optId === "reasoning_effort"
    ) {
      if (currentVal) currentEffortValue = normalizeEffortValue(currentVal);
      const opts = Array.isArray(opt.options) ? opt.options : [];
      for (const choice of opts) {
        const cRec = asRecord(choice);
        if (!cRec) continue;
        const val = typeof cRec.value === "string" ? cRec.value.trim() : "";
        if (!val) continue;
        const name = typeof cRec.name === "string" && cRec.name.trim() ? cRec.name.trim() : val;
        thoughtLevels.push({ value: val, name });
      }
    }
  }

  const modelGroups = mergeModelCatalog({
    existing: existingGroups,
    flatModels,
    configModels,
    thoughtLevels,
  });

  if (currentModelId && !currentModelLabel) {
    const flatMatch = flatModels.find((m) => m.id === currentModelId);
    if (flatMatch) {
      currentModelLabel = flatMatch.name;
    } else {
      const grpMatch = modelGroups.find((g) => g.id === currentModelId);
      if (grpMatch) currentModelLabel = grpMatch.name;
    }
  }

  let activeModel: ActiveModelInfo | null = null;
  if (currentModelId || currentModelLabel || currentEffortValue) {
    // Preserve previous effort when a partial config_option_update sends only base model without thought_level.
    const resolved = resolveModelSelection(
      modelGroups,
      {
        modelId: currentModelId ?? previousActive?.id ?? null,
        baseModelId: !currentModelId ? previousActive?.baseId ?? null : null,
        effort: currentEffortValue ?? undefined,
      },
      previousActive
    );
    activeModel = {
      ...resolved.info,
      ...(currentModelLabel && !resolved.info.family ? { family: currentModelLabel } : {}),
    };
    if (currentEffortValue && !activeModel.effortValue) {
      activeModel.effortValue = currentEffortValue;
      activeModel.effort = normalizeEffortLabel(currentEffortValue);
    }
  }

  return {
    activeModel,
    availableModels: flatModels,
    modelGroups,
  };
}

function safeCloneForEvent(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function spawnAgyAcp(agyBin: string, cwd: string): SpawnedStream {
  const proc = Bun.spawn([agyBin, "acp", "--stdio"], {
    cwd,
    env: childEnvWithoutPort(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (!proc.stdin || typeof proc.stdin === "number" || !proc.stdout || typeof proc.stdout === "number") {
    throw new Error("Failed to open stdin/stdout pipes for agy acp");
  }

  const stderrLines: string[] = [];
  if (proc.stderr && typeof proc.stderr !== "number") {
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            stderrLines.push(redactSensitive(trimmed));
            if (stderrLines.length > 50) stderrLines.shift();
          }
        }
        const tail = buffer.trim();
        if (tail) {
          stderrLines.push(redactSensitive(tail));
          if (stderrLines.length > 50) stderrLines.shift();
        }
      } catch {
        // Ignore stderr pipe teardown errors during process shutdown
      }
    })();
  }

  const stdinSink = proc.stdin;
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      stdinSink.write(chunk);
      stdinSink.flush();
    },
    close() {
      stdinSink.end();
    },
    abort() {
      stdinSink.end();
    },
  });

  const stream = acp.ndJsonStream(output, proc.stdout);
  return { proc, stream, stderrLines };
}

export class AcpSessionManager {
  private readonly managed = new Map<string, ManagedSession>();
  private readonly connecting = new Map<string, Promise<ManagedSession>>();
  private lastKnownModel: ActiveModelInfo | null = null;
  private lastAvailableModels: ModelOption[] = [];
  private lastModelGroups: ModelGroup[] = [];

  constructor(
    private readonly config: BridgeConfig,
    private readonly store: EventStore,
    private readonly hub: WsHub,
    private readonly checkpoints?: ShadowCheckpointManager
  ) {}

  getExecutionMode(): ExecutionMode {
    return parseExecutionMode(this.store.getSetting(SETTING_EXECUTION_MODE));
  }

  private getPreferredModel(): PreferredModelSetting | null {
    const raw = this.store.getSetting(SETTING_PREFERRED_MODEL);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<PreferredModelSetting>;
      if (typeof parsed.baseId === "string" && parsed.baseId.trim()) {
        return {
          baseId: parsed.baseId.trim(),
          effortValue:
            typeof parsed.effortValue === "string" && parsed.effortValue.trim()
              ? normalizeEffortValue(parsed.effortValue)
              : null,
          compositeId:
            typeof parsed.compositeId === "string" && parsed.compositeId.trim()
              ? parsed.compositeId.trim()
              : null,
        };
      }
    } catch {
      // Ignore malformed stored preference
    }
    return null;
  }

  private savePreferredModel(pref: PreferredModelSetting): void {
    this.store.setSetting(SETTING_PREFERRED_MODEL, JSON.stringify(pref));
  }

  private async applyModelToAcpSession(
    ctx: acp.ClientContext,
    acpSessionId: string,
    target: { baseId: string; effortValue: string | null; compositeId: string | null }
  ): Promise<void> {
    let appliedModel = false;
    let appliedEffort = target.effortValue === null;

    // Prefer structured ACP session/set_config_option (base model + thought_level)
    try {
      await withTimeout(
        ctx.request("session/set_config_option" as never, {
          sessionId: acpSessionId,
          configId: "model",
          value: target.baseId,
        } as never),
        10_000,
        "session/set_config_option(model)"
      );
      appliedModel = true;
    } catch {
      // Fall back to composite session/set_model below
    }

    if (appliedModel && target.effortValue) {
      try {
        await withTimeout(
          ctx.request("session/set_config_option" as never, {
            sessionId: acpSessionId,
            configId: "thought_level",
            value: target.effortValue,
          } as never),
          10_000,
          "session/set_config_option(thought_level)"
        );
        appliedEffort = true;
      } catch {
        // Fall back to composite session/set_model below
      }
    }

    if (!appliedModel || !appliedEffort) {
      const composite = target.compositeId || (target.effortValue ? `${target.baseId}-${target.effortValue}` : target.baseId);
      await withTimeout(
        ctx.request("session/set_model" as never, {
          sessionId: acpSessionId,
          modelId: composite,
        } as never),
        10_000,
        "session/set_model"
      );
    }
  }

  private async applyExecutionModeToAcpSession(
    ctx: acp.ClientContext,
    acpSessionId: string,
    mode: ExecutionMode
  ): Promise<void> {
    const acpMode = acpModeForExecutionMode(mode);
    try {
      await withTimeout(
        ctx.request("session/set_config_option" as never, {
          sessionId: acpSessionId,
          configId: "mode",
          value: acpMode,
        } as never),
        3_000,
        "session/set_config_option(mode)"
      );
    } catch {
      try {
        await withTimeout(
          ctx.request("session/set_mode" as never, {
            sessionId: acpSessionId,
            modeId: acpMode,
          } as never),
          3_000,
          "session/set_mode"
        );
      } catch {
        // Older ACP builds may not expose runtime mode switching; bridge-side enforcement still applies.
      }
    }
  }

  async setExecutionMode(mode: ExecutionMode, sessionId?: string): Promise<ExecutionMode> {
    this.store.setSetting(SETTING_EXECUTION_MODE, mode);
    const targets = sessionId
      ? [this.managed.get(sessionId)].filter((m): m is ManagedSession => Boolean(m && !m.closing))
      : Array.from(this.managed.values()).filter((m) => !m.closing);

    await Promise.allSettled(
      targets.map((m) => this.applyExecutionModeToAcpSession(m.ctx, m.acpSessionId, mode))
    );

    if (sessionId && this.store.getSessionById(sessionId)) {
      this.persistAndBroadcast(sessionId, "session_mode_update", {
        sessionId,
        executionMode: mode,
      });
    } else {
      for (const m of targets) {
        this.persistAndBroadcast(m.sessionId, "session_mode_update", {
          sessionId: m.sessionId,
          executionMode: mode,
        });
      }
    }
    return mode;
  }

  /**
   * Synchronously persists to bun:sqlite BEFORE broadcasting to connected WS clients.
   */
  private persistAndBroadcast<TPayload>(
    sessionId: string,
    type: string,
    payload: TPayload
  ): BridgeEvent<TPayload> {
    const event = this.store.appendEvent(sessionId, type, payload);
    this.hub.broadcast(event);
    return event;
  }

  private setSessionStatus(sessionId: string, status: SessionStatus, reason?: string): void {
    const active = this.managed.get(sessionId);
    if (active) active.status = status;
    this.store.updateSessionStatus(sessionId, status);
    this.persistAndBroadcast(sessionId, "session_status", {
      status,
      ...(reason ? { reason } : {}),
    });
  }

  private deriveStatusForManaged(managed: ManagedSession): SessionStatus {
    if (managed.pendingPermissions.size > 0) return "awaiting_approval";
    if (managed.activeTurn) return "running";
    if (managed.status === "error") return "error";
    return "idle";
  }

  private syncManagedStatus(sessionId: string, managed: ManagedSession, reason?: string): void {
    const nextStatus = this.deriveStatusForManaged(managed);
    this.setSessionStatus(sessionId, nextStatus, reason);
  }

  getSessionStatus(sessionId: string): SessionStatus {
    const managed = this.managed.get(sessionId);
    if (managed && !managed.closing) {
      return this.deriveStatusForManaged(managed);
    }
    const stored = this.store.getSessionById(sessionId)?.status ?? "idle";
    // Heal stale awaiting_approval / running rows when no live session or pending permission exists
    if (stored === "awaiting_approval" || stored === "running") {
      this.store.updateSessionStatus(sessionId, "idle");
      return "idle";
    }
    return stored;
  }

  isTurnRunning(sessionId: string): boolean {
    const active = this.managed.get(sessionId);
    return Boolean(active && active.activeTurn);
  }

  emitRewound(sessionId: string, payload: SessionRewoundPayload): void {
    this.persistAndBroadcast(sessionId, "session_rewound", payload);
  }

  getPendingPermissionIds(sessionId: string): string[] {
    const active = this.managed.get(sessionId);
    if (!active) return [];
    return Array.from(active.pendingPermissions.values())
      .filter((e) => !e.settled)
      .map((e) => e.requestId);
  }

  getPendingPermissions(sessionId: string): PermissionRequestPayload[] {
    const active = this.managed.get(sessionId);
    if (!active) return [];
    return Array.from(active.pendingPermissions.values())
      .filter((e) => !e.settled)
      .map((e) => e.payload);
  }

  getSessionModel(sessionId: string): ActiveModelInfo {
    const active = sessionId ? this.managed.get(sessionId) : undefined;
    if (active) return active.activeModel;
    const pref = this.getPreferredModel();
    if (pref) {
      const groups = this.getModelGroups(sessionId);
      return resolveModelSelection(
        groups,
        { modelId: pref.compositeId, baseModelId: pref.baseId, effort: pref.effortValue },
        this.lastKnownModel
      ).info;
    }
    if (this.lastKnownModel) return this.lastKnownModel;
    return readConfiguredModelFromSettings() ?? {
      id: null,
      baseId: null,
      label: "Default model",
      family: null,
      effort: null,
      effortValue: null,
    };
  }

  getAvailableModels(sessionId?: string): ModelOption[] {
    if (sessionId) {
      const active = this.managed.get(sessionId);
      if (active && active.availableModels.length > 0) {
        return active.availableModels;
      }
    }
    return this.lastAvailableModels;
  }

  getModelGroups(sessionId?: string, catalogFallback: ModelOption[] = []): ModelGroup[] {
    const active = sessionId ? this.managed.get(sessionId) : undefined;
    const existing =
      active && active.modelGroups.length > 0 ? active.modelGroups : this.lastModelGroups;
    return mergeModelCatalog({
      existing,
      flatModels: catalogFallback,
    });
  }

  async setPreferredModel(
    selection: { modelId?: string; baseModelId?: string; effort?: string | null },
    catalogFallback: ModelOption[] = []
  ): Promise<{ activeModel: ActiveModelInfo; modelGroups: ModelGroup[] }> {
    const groups = this.getModelGroups(undefined, catalogFallback);
    if (groups.length > 0 && this.lastModelGroups.length === 0) {
      this.lastModelGroups = groups;
    }
    const resolved = resolveModelSelection(groups, selection, this.lastKnownModel);
    this.savePreferredModel({
      baseId: resolved.baseId,
      effortValue: resolved.effortValue,
      compositeId: resolved.compositeId,
    });
    this.lastKnownModel = resolved.info;
    return { activeModel: resolved.info, modelGroups: groups };
  }

  async setSessionModel(
    sessionId: string,
    selection: string | { modelId?: string; baseModelId?: string; effort?: string | null },
    catalogFallback: ModelOption[] = []
  ): Promise<{ activeModel: ActiveModelInfo; modelGroups: ModelGroup[] }> {
    const req =
      typeof selection === "string" ? { modelId: selection } : selection;
    if (!req.modelId?.trim() && !req.baseModelId?.trim()) {
      throw new BridgeSessionError("INVALID_MODEL", "Model ID is required.", 400);
    }

    const active = this.managed.get(sessionId);
    const groups = this.getModelGroups(sessionId, catalogFallback);
    const prevActive = active?.activeModel ?? this.lastKnownModel;
    const resolved = resolveModelSelection(groups, req, prevActive);

    if (active && !active.closing) {
      try {
        await this.applyModelToAcpSession(active.ctx, active.acpSessionId, {
          baseId: resolved.baseId,
          effortValue: resolved.effortValue,
          compositeId: resolved.compositeId,
        });
        active.activeModel = resolved.info;
        active.modelGroups = groups;
      } catch (err) {
        throw new BridgeSessionError(
          "SET_MODEL_FAILED",
          redactSensitive(err instanceof Error ? err.message : "Failed to switch model."),
          502
        );
      }
    }

    this.savePreferredModel({
      baseId: resolved.baseId,
      effortValue: resolved.effortValue,
      compositeId: resolved.compositeId,
    });
    this.lastKnownModel = resolved.info;
    if (groups.length > 0) this.lastModelGroups = groups;

    this.persistAndBroadcast(sessionId, "session_model_update", {
      sessionId,
      model: resolved.info,
      modelGroups: groups,
    });
    return { activeModel: resolved.info, modelGroups: groups };
  }

  getStats(): { activeSessions: number; runningTurns: number; childRssBytes: number } {
    let runningTurns = 0;
    let childRssBytes = 0;
    for (const session of this.managed.values()) {
      if (session.activeTurn) runningTurns += 1;
      const rss = getProcessRssBytes(session.proc.pid);
      if (rss !== null) childRssBytes += rss;
    }
    return {
      activeSessions: this.managed.size,
      runningTurns,
      childRssBytes,
    };
  }

  async createOrResumeSession(options: {
    projectId: string;
    sessionId?: string;
    resumeAcpSessionId?: string;
  }): Promise<SessionRecord> {
    const project = this.store.getProjectById(options.projectId);
    if (!project) {
      throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
    }
    const projectRealPath = await resolveProjectDir(this.config.projectsRoot, project.path);
    this.store.touchProject(project.id);

    let record: SessionRecord | null = null;
    if (options.sessionId) {
      record = this.store.getSessionById(options.sessionId);
      if (!record || record.project_id !== project.id) {
        throw new BridgeSessionError("SESSION_NOT_FOUND", "Session not found in this project.", 404);
      }
    } else if (options.resumeAcpSessionId) {
      const existing = this.store.getSessionByAcpId(options.resumeAcpSessionId);
      if (existing && existing.project_id === project.id) {
        record = existing;
      } else {
        record = this.store.createSession(project.id, options.resumeAcpSessionId);
      }
    } else {
      record = this.store.createSession(project.id, null);
    }

    await this.ensureConnected(record.id, projectRealPath);
    return this.store.getSessionById(record.id) ?? record;
  }

  private async ensureConnected(sessionId: string, verifiedProjectPath?: string): Promise<ManagedSession> {
    const existing = this.managed.get(sessionId);
    if (existing && !existing.closing) {
      return existing;
    }

    const inFlight = this.connecting.get(sessionId);
    if (inFlight) {
      return inFlight;
    }

    const connectPromise = this.spawnAndConnect(sessionId, verifiedProjectPath).finally(() => {
      this.connecting.delete(sessionId);
    });
    this.connecting.set(sessionId, connectPromise);
    return connectPromise;
  }

  private async spawnAndConnect(sessionId: string, verifiedProjectPath?: string): Promise<ManagedSession> {
    const record = this.store.getSessionById(sessionId);
    if (!record) {
      throw new BridgeSessionError("SESSION_NOT_FOUND", "Session not found.", 404);
    }
    const project = this.store.getProjectById(record.project_id);
    if (!project) {
      throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
    }

    const projectPath = verifiedProjectPath ?? (await resolveProjectDir(this.config.projectsRoot, project.path));
    const spawned = spawnAgyAcp(this.config.agyBin, projectPath);

    let managedRef: ManagedSession | null = null;

    const clientApp = acp
      .client({ name: "mobile-agy-ide-bridge" })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        const updateType = params.update.sessionUpdate;
        if (updateType === "session_info_update" && typeof params.update.title === "string") {
          this.store.updateSessionTitle(sessionId, params.update.title);
        }
        const managed = managedRef;
        if (managed && updateType === "config_option_update") {
          const meta = extractModelMetadata(
            { configOptions: (params.update as { configOptions?: unknown }).configOptions },
            managed.modelGroups,
            managed.activeModel
          );
          if (meta.modelGroups.length > 0) {
            managed.modelGroups = meta.modelGroups;
            this.lastModelGroups = meta.modelGroups;
          }
          if (meta.activeModel) {
            managed.activeModel = meta.activeModel;
            this.lastKnownModel = meta.activeModel;
            this.persistAndBroadcast(sessionId, "session_model_update", {
              sessionId,
              model: meta.activeModel,
              modelGroups: managed.modelGroups,
            });
          }
        }
        if (managed && (updateType === "tool_call" || updateType === "tool_call_update")) {
          const upd = asRecord(params.update);
          const tcId = typeof upd?.toolCallId === "string" ? upd.toolCallId : null;
          if (upd && tcId) {
            const prev = managed.lastToolCalls.get(tcId) ?? {};
            const prevRaw = asRecord(prev.rawInput);
            const nextRaw = asRecord(upd.rawInput);
            managed.lastToolCalls.set(tcId, {
              ...prev,
              ...upd,
              ...(prevRaw || nextRaw ? { rawInput: { ...(prevRaw ?? {}), ...(nextRaw ?? {}) } } : {}),
            });
            if (managed.lastToolCalls.size > 50) {
              const oldest = managed.lastToolCalls.keys().next().value;
              if (oldest) managed.lastToolCalls.delete(oldest);
            }
          }
        }
        // Synchronous SQLite insert happens BEFORE broadcast to connected WS clients
        this.persistAndBroadcast(sessionId, updateType, params);
      })
      .onRequest(acp.methods.client.session.requestPermission, ({ requestId, params, signal }) => {
        const managed = managedRef;
        if (!managed || managed.closing) {
          return { outcome: { outcome: "cancelled" } };
        }

        const acpRequestId = normalizeAcpRequestId(requestId);
        // Use a UUID suffix instead of an in-memory counter so permission IDs
        // never collide with historical SQLite permission_resolved rows after bridge restarts.
        const uniqueRequestId = `perm_${sessionId.slice(0, 8)}_${randomUUID().slice(0, 12)}`;
        const expiresAt = new Date(Date.now() + this.config.permissionTimeoutMs).toISOString();

        const rawParamsRec = asRecord(params);
        const rawToolCall = rawParamsRec?.toolCall ?? rawParamsRec?.tool_call ?? null;
        const incomingToolRec = asRecord(rawToolCall);
        const lookupToolId =
          (typeof incomingToolRec?.toolCallId === "string" && incomingToolRec.toolCallId) ||
          (typeof incomingToolRec?.id === "string" && incomingToolRec.id) ||
          null;
        const cachedToolCall = lookupToolId ? managed.lastToolCalls.get(lookupToolId) ?? null : null;
        const summary = extractPermissionToolSummary(rawToolCall, cachedToolCall);
        const normalizedOptions = normalizePermissionOptions(
          rawParamsRec?.options ?? params?.options
        );

        const payload: PermissionRequestPayload = {
          requestId: uniqueRequestId,
          acpRequestId,
          sessionId,
          acpSessionId: typeof params?.sessionId === "string" ? params.sessionId : managed.acpSessionId,
          toolCallId: summary.toolCallId,
          title: summary.title,
          command: summary.command,
          isDaemon: summary.isDaemon,
          toolCall: safeCloneForEvent(summary.mergedToolCall ?? rawToolCall),
          options: normalizedOptions,
          _meta: asRecord(rawParamsRec?._meta) ?? null,
          expiresAt,
          rawParams: safeCloneForEvent(params),
        };

        if (signal.aborted) {
          return { outcome: { outcome: "cancelled" } };
        }

        // Respect persisted execution mode (Request Review / Auto / Always Proceed).
        // Return directly from onRequest BEFORE creating a pending Promise — returning inside
        // a Promise executor silently drops the return value and hangs `agy` indefinitely.
        const currentMode = this.getExecutionMode();
        if (currentMode === "always-proceed" || currentMode === "auto") {
          const allowOpt = pickAllowOption(normalizedOptions);
          const decision =
            currentMode === "always-proceed"
              ? { safe: true, reason: "Always Proceed mode" }
              : classifyAutoApproval(payload, managed.projectPath);

          if (allowOpt && decision.safe) {
            const resolvedPayload: PermissionResolvedPayload = {
              requestId: uniqueRequestId,
              acpRequestId,
              outcome: { outcome: "selected", optionId: allowOpt.optionId },
              selectedKind: allowOpt.kind,
              reason: "auto_approved",
              autoApproved: true,
              safetyReason: decision.reason,
              title: summary.title,
              command: summary.command,
            };
            this.persistAndBroadcast(sessionId, "permission_resolved", resolvedPayload);
            return { outcome: resolvedPayload.outcome };
          }
        }

        return new Promise<acp.RequestPermissionResponse>((resolvePromise) => {
          const entry: PendingPermissionEntry = {
            requestId: uniqueRequestId,
            sessionId,
            acpRequestId,
            toolCallId: summary.toolCallId,
            title: summary.title,
            command: summary.command,
            isDaemon: summary.isDaemon,
            options: normalizedOptions,
            payload,
            settled: false,
            timer: undefined as unknown as Timer,
            cleanupAbort: () => undefined,
            settle: (outcome, selectedKind, reason) => {
              if (entry.settled) return;
              entry.settled = true;
              clearTimeout(entry.timer);
              entry.cleanupAbort();
              managed.pendingPermissions.delete(uniqueRequestId);

              const resolvedPayload: PermissionResolvedPayload = {
                requestId: uniqueRequestId,
                acpRequestId,
                outcome,
                selectedKind,
                reason,
              };
              this.persistAndBroadcast(sessionId, "permission_resolved", resolvedPayload);

              if (!managed.closing) {
                this.syncManagedStatus(sessionId, managed);
              }

              resolvePromise({ outcome });
            },
          };

          entry.timer = setTimeout(() => {
            entry.settle({ outcome: "cancelled" }, null, "timeout");
          }, this.config.permissionTimeoutMs);

          const onAbort = () => {
            entry.settle({ outcome: "cancelled" }, null, "cancel");
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
          entry.cleanupAbort = () => signal.removeEventListener("abort", onAbort);

          // Record and persist permission payload BEFORE broadcasting awaiting_approval
          // so no client can ever see "Approval needed" without the full payload.
          managed.pendingPermissions.set(uniqueRequestId, entry);
          this.persistAndBroadcast(sessionId, "session/request_permission", payload);
          this.syncManagedStatus(sessionId, managed);
        });
      })
      .onRequest("*", ({ method }) => {
        throw acp.RequestError.methodNotFound(method);
      });

    let resolveReady!: (managed: ManagedSession) => void;
    let rejectReady!: (err: unknown) => void;
    const readyPromise = new Promise<ManagedSession>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    let resolveShutdown!: () => void;
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });

    const connectionPromise = clientApp
      .connectWith(spawned.stream, async (ctx) => {
        try {
          await withTimeout(
            ctx.request(acp.methods.agent.initialize, {
              protocolVersion: acp.PROTOCOL_VERSION,
              clientCapabilities: {},
              clientInfo: {
                name: "mobile-agy-ide-bridge",
                version: "0.1.0",
              },
            }),
            this.config.turnTimeoutMs,
            "initialize"
          );

          let acpSessionId: string;
          let sessionInitResponse: unknown = null;
          if (record.acp_session_id) {
            const resumed = (await withTimeout(
              ctx.request(acp.methods.agent.session.resume, {
                sessionId: record.acp_session_id,
                cwd: projectPath,
                mcpServers: [],
              }),
              this.config.turnTimeoutMs,
              "session/resume"
            )) as acp.ResumeSessionResponse & { sessionId?: string };
            acpSessionId = typeof resumed.sessionId === "string" ? resumed.sessionId : record.acp_session_id;
            sessionInitResponse = resumed;
          } else {
            const created = await withTimeout(
              ctx.request(acp.methods.agent.session.new, {
                cwd: projectPath,
                mcpServers: [],
              }),
              this.config.turnTimeoutMs,
              "session/new"
            );
            acpSessionId = created.sessionId;
            sessionInitResponse = created;
            this.store.updateSessionAcpId(sessionId, acpSessionId);
          }

          const modelMeta = extractModelMetadata(
            sessionInitResponse,
            this.lastModelGroups,
            this.lastKnownModel
          );
          if (modelMeta.availableModels.length > 0) {
            this.lastAvailableModels = modelMeta.availableModels;
          }
          if (modelMeta.modelGroups.length > 0) {
            this.lastModelGroups = modelMeta.modelGroups;
          }

          let initialModel =
            modelMeta.activeModel ??
            this.lastKnownModel ??
            readConfiguredModelFromSettings() ?? {
              id: null,
              baseId: null,
              label: "Default model",
              family: null,
              effort: null,
              effortValue: null,
            };

          // Apply user's persisted pre-session model & effort preference before the first prompt.
          const prefModel = this.getPreferredModel();
          if (prefModel) {
            const resolvedPref = resolveModelSelection(
              modelMeta.modelGroups,
              {
                modelId: prefModel.compositeId,
                baseModelId: prefModel.baseId,
                effort: prefModel.effortValue,
              },
              initialModel
            );
            try {
              await this.applyModelToAcpSession(ctx, acpSessionId, {
                baseId: resolvedPref.baseId,
                effortValue: resolvedPref.effortValue,
                compositeId: resolvedPref.compositeId,
              });
              initialModel = resolvedPref.info;
            } catch {
              // Keep ACP's reported model if preference cannot be applied on this build.
            }
          }

          // Apply user's persisted execution mode (default vs accept-edits for auto/always-proceed).
          // Skip unnecessary RPC when already in Request Review ("default") mode.
          const persistedMode = this.getExecutionMode();
          if (persistedMode !== "default") {
            await this.applyExecutionModeToAcpSession(ctx, acpSessionId, persistedMode);
          }

          if (initialModel.id || initialModel.baseId) {
            this.lastKnownModel = initialModel;
          }

          const managed: ManagedSession = {
            sessionId,
            projectId: project.id,
            projectPath,
            proc: spawned.proc,
            ctx,
            acpSessionId,
            stderrLines: spawned.stderrLines,
            activeTurn: false,
            status: "idle",
            promptCount: 0,
            consecutiveErrors: 0,
            circuitOpenUntilMs: 0,
            lastToolCalls: new Map(),
            pendingPermissions: new Map(),
            activeModel: initialModel,
            availableModels: modelMeta.availableModels,
            modelGroups: modelMeta.modelGroups,
            resolveShutdown,
            connectionPromise: Promise.resolve(),
            closing: false,
          };

          managedRef = managed;
          this.managed.set(sessionId, managed);
          this.store.updateSessionStatus(sessionId, "idle");
          resolveReady(managed);

          // Hold the connectWith scope open for the lifetime of this session
          await shutdownPromise;
        } catch (err) {
          rejectReady(err);
          throw err;
        }
      })
      .catch(() => {
        // Handled via readyPromise rejection or proc exit cleanup
      })
      .finally(() => {
        const managed = managedRef;
        if (managed) {
          managed.closing = true;
          this.cancelAllPendingPermissions(managed, "disconnect");
          this.managed.delete(sessionId);
        }
        try {
          spawned.proc.kill();
        } catch {
          // Process may already be dead
        }
      });

    // Guard unexpected early process exit
    void spawned.proc.exited.then(() => {
      const managed = managedRef;
      if (managed && !managed.closing) {
        managed.closing = true;
        this.cancelAllPendingPermissions(managed, "disconnect");
        const wasRunning = managed.activeTurn;
        managed.activeTurn = false;
        managed.resolveShutdown();
        this.managed.delete(sessionId);
        this.setSessionStatus(sessionId, wasRunning ? "error" : "idle", "process_exited");
      } else if (!managed) {
        rejectReady(new BridgeSessionError("ACP_SPAWN_FAILED", "agy acp exited before session became ready.", 502));
      }
    });

    try {
      const managed = await readyPromise;
      managed.connectionPromise = connectionPromise;
      return managed;
    } catch (err) {
      resolveShutdown();
      try {
        spawned.proc.kill();
      } catch {
        // ignore
      }
      await spawned.proc.exited.catch(() => undefined);
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new BridgeSessionError("ACP_CONNECT_FAILED", redactSensitive(rawMessage), 502);
    }
  }

  /**
   * Starts a single prompt turn. Never retries automatically on error or reconnect.
   */
  async sendPrompt(sessionId: string, text: string): Promise<void> {
    const managed = await this.ensureConnected(sessionId);

    if (managed.activeTurn) {
      throw new BridgeSessionError(
        "TURN_ALREADY_RUNNING",
        "A prompt turn is already running on this session. Cancel it or wait for completion.",
        409
      );
    }

    if (managed.promptCount >= this.config.maxPromptsPerSession) {
      throw new BridgeSessionError(
        "PROMPT_LIMIT_REACHED",
        `Safety circuit breaker: session reached maximum limit of ${this.config.maxPromptsPerSession} prompts.`,
        429
      );
    }

    const now = Date.now();
    if (managed.circuitOpenUntilMs > now) {
      const remainingSec = Math.ceil((managed.circuitOpenUntilMs - now) / 1000);
      throw new BridgeSessionError(
        "CIRCUIT_BREAKER_OPEN",
        `Safety circuit breaker active after repeated errors. Retry manually in ${remainingSec}s.`,
        429
      );
    }

    managed.activeTurn = true;
    managed.promptCount += 1;
    const startedAt = Date.now();

    // Create an isolated Shadow-Git pre-turn checkpoint BEFORE dispatching the prompt
    if (this.checkpoints) {
      const project = this.store.getProjectById(managed.projectId);
      if (project) {
        try {
          const cp = await this.checkpoints.createCheckpoint({
            sessionId,
            projectId: project.id,
            projectName: project.name,
            projectPath: managed.projectPath,
            promptPreview: text,
          });
          this.persistAndBroadcast(sessionId, "checkpoint_created", {
            checkpointId: cp.checkpointId,
            sessionId: cp.sessionId,
            project: cp.project,
            commitHash: cp.commitHash,
            promptPreview: cp.promptPreview,
            createdAt: cp.createdAt,
          });
        } catch (err) {
          managed.activeTurn = false;
          managed.promptCount -= 1;
          const message = redactSensitive(err instanceof Error ? err.message : String(err));
          throw new BridgeSessionError("CHECKPOINT_FAILED", `Failed to create pre-turn checkpoint: ${message}`, 500);
        }
      }
    }

    this.persistAndBroadcast(sessionId, "user_prompt", { text });
    const currentSession = this.store.getSessionById(sessionId);
    if (isGenericChatTitle(currentSession?.title)) {
      const autoTitle = deriveChatTitle(text);
      if (autoTitle) {
        this.store.updateSessionTitle(sessionId, autoTitle);
        this.persistAndBroadcast(sessionId, "session_title_updated", {
          sessionId,
          title: autoTitle,
        });
      }
    }
    this.setSessionStatus(sessionId, "running");

    // Fire turn execution asynchronously so WS message handler stays responsive
    // for permission_response and cancel frames. Zero automatic retries.
    void (async () => {
      try {
        const result = await withTimeout(
          managed.ctx.request(acp.methods.agent.session.prompt, {
            sessionId: managed.acpSessionId,
            prompt: [{ type: "text", text }],
          }),
          this.config.turnTimeoutMs,
          "session/prompt"
        );

        managed.consecutiveErrors = 0;
        managed.circuitOpenUntilMs = 0;
        managed.activeTurn = false;
        this.cancelAllPendingPermissions(managed, "cancel");

        const resultWithUsage = result as acp.PromptResponse & { usage?: unknown };
        this.persistAndBroadcast(sessionId, "turn_complete", {
          stopReason: result.stopReason,
          usage: resultWithUsage.usage ?? null,
          durationMs: Date.now() - startedAt,
        });
        this.syncManagedStatus(sessionId, managed);
      } catch (err) {
        this.cancelAllPendingPermissions(managed, "cancel");
        managed.activeTurn = false;
        managed.consecutiveErrors += 1;
        const circuitOpen = managed.consecutiveErrors >= this.config.circuitBreakerThreshold;
        if (circuitOpen) {
          managed.circuitOpenUntilMs = Date.now() + this.config.circuitBreakerCooldownMs;
        }
        const message = redactSensitive(err instanceof Error ? err.message : String(err));
        this.persistAndBroadcast(sessionId, "turn_error", {
          message,
          retryable: false,
          consecutiveErrors: managed.consecutiveErrors,
          circuitOpen,
        });
        this.setSessionStatus(sessionId, "error", "turn_error");
      }
    })();
  }

  resolvePermission(
    sessionId: string,
    requestId: string,
    optionId: string
  ): { ok: true } | { ok: false; code: string; message: string } {
    const managed = this.managed.get(sessionId);
    if (!managed) {
      return {
        ok: false,
        code: "SESSION_NOT_ACTIVE",
        message: "No active ACP session exists for this sessionId.",
      };
    }

    const entry = managed.pendingPermissions.get(requestId);
    if (!entry || entry.settled) {
      return {
        ok: false,
        code: "PERMISSION_NOT_FOUND",
        message: `No pending permission request found for requestId '${requestId}'.`,
      };
    }

    if (optionId === "cancelled") {
      entry.settle({ outcome: "cancelled" }, null, "user");
      return { ok: true };
    }

    const matched = entry.options.find((opt) => opt.optionId === optionId);
    if (!matched) {
      return {
        ok: false,
        code: "INVALID_PERMISSION_OPTION",
        message: `Option '${optionId}' is not offered by this permission request.`,
      };
    }

    entry.settle({ outcome: "selected", optionId: matched.optionId }, matched.kind, "user");
    return { ok: true };
  }

  async cancelTurn(sessionId: string): Promise<void> {
    const managed = this.managed.get(sessionId);
    if (!managed) {
      const stored = this.store.getSessionById(sessionId);
      if (stored && (stored.status === "awaiting_approval" || stored.status === "running")) {
        this.setSessionStatus(sessionId, "idle", "cancelled");
      }
      return;
    }

    this.cancelAllPendingPermissions(managed, "cancel");
    if (managed.activeTurn) {
      try {
        await managed.ctx.notify(acp.methods.agent.session.cancel, {
          sessionId: managed.acpSessionId,
        });
      } catch {
        // Agent may already be finishing or disconnected
      }
    } else if (!managed.closing) {
      this.syncManagedStatus(sessionId, managed, "cancelled");
    }
  }

  private cancelAllPendingPermissions(
    managed: ManagedSession,
    reason: PermissionResolvedPayload["reason"]
  ): void {
    for (const entry of Array.from(managed.pendingPermissions.values())) {
      entry.settle({ outcome: "cancelled" }, null, reason);
    }
  }

  async shutdownProject(projectId: string): Promise<void> {
    const targets = Array.from(this.managed.values()).filter((m) => m.projectId === projectId);
    for (const managed of targets) {
      managed.closing = true;
      this.cancelAllPendingPermissions(managed, "shutdown");
      managed.resolveShutdown();
      this.managed.delete(managed.sessionId);
      try {
        managed.proc.kill();
      } catch {
        // ignore
      }
    }
    await Promise.allSettled(targets.map((m) => m.proc.exited));
  }

  async shutdown(): Promise<void> {
    const activeSessions = Array.from(this.managed.values());
    for (const managed of activeSessions) {
      managed.closing = true;
      this.cancelAllPendingPermissions(managed, "shutdown");
      managed.resolveShutdown();
      try {
        managed.proc.kill();
      } catch {
        // ignore
      }
    }
    await Promise.allSettled(activeSessions.map((m) => m.proc.exited));
    this.managed.clear();
  }
}
