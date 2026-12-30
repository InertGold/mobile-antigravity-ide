import { create } from "zustand";
import {
  buildWsUrl,
  createFileEntry,
  createOrResumeSession,
  createProject,
  deleteFileEntry,
  deleteProjectApi,
  fetchFile,
  fetchFiles,
  fetchGitStatus,
  fetchHealth,
  fetchModels,
  fetchProcesses,
  fetchProjects,
  fetchSessionEvents,
  fetchSessions,
  fetchSessionState,
  fetchUsage,
  gitBranch,
  gitCommit,
  gitPull,
  gitPush,
  gitStage,
  initGitRepo,
  renameFileEntry,
  rewindToCheckpoint,
  saveFile,
  sendKeepalive,
  setExecutionModeApi,
  setPreferredModel,
  setSessionModel,
} from "../lib/api.ts";
import {
  getCachedFile,
  getCachedTree,
  getLastEventId,
  getStoredActiveProjectId,
  getStoredActiveSessionId,
  removeCachedFile,
  removeCachedFilesByPrefix,
  removeCachedProject,
  setCachedFile,
  setCachedTree,
  setLastEventId,
  setStoredActiveProjectId,
  setStoredActiveSessionId,
} from "../lib/cache.ts";
import { deriveChatTitle, isGenericChatTitle, normalizePermissionRequest } from "../lib/events.ts";
import type {
  ActiveModelInfo,
  BridgeEvent,
  CodeContextChip,
  ConfigTabId,
  DiffSubTab,
  ExecutionMode,
  FileEntry,
  GitStatusResponse,
  ManagedProcessInfo,
  ModelGroup,
  ModelOption,
  PermissionRequestPayload,
  ProjectRecord,
  SessionRecord,
  SessionStatus,
  TabId,
  UsageResponse,
  WsConnState,
  WsServerFrame,
} from "../types.ts";

interface IdeState {
  // Navigation
  activeTab: TabId;
  diffSubTab: DiffSubTab;
  setActiveTab: (tab: TabId) => void;
  setDiffSubTab: (sub: DiffSubTab) => void;

  // Projects & Usage
  projects: ProjectRecord[];
  activeProjectId: string | null;
  bridgeReachable: boolean;
  authenticated: boolean | null;
  authModalOpen: boolean;
  setAuthModalOpen: (open: boolean) => void;
  refreshHealthAndUsage: () => Promise<void>;
  usage: UsageResponse | null;
  usageLoading: boolean;
  usageError: string | null;
  projectModalOpen: boolean;
  setProjectModalOpen: (open: boolean) => void;
  toast: { kind: "info" | "ok" | "err"; message: string } | null;
  showToast: (kind: "info" | "ok" | "err", message: string) => void;
  clearToast: () => void;

  // Git
  gitStatus: GitStatusResponse | null;
  gitLoading: boolean;
  gitSheetOpen: boolean;
  setGitSheetOpen: (open: boolean) => void;

  // Processes & Config Sheets (Phase 1B)
  processes: ManagedProcessInfo[];
  processSheetOpen: boolean;
  processSheetFocusId: string | null;
  setProcessSheetOpen: (open: boolean, focusId?: string | null) => void;
  refreshProcesses: () => Promise<void>;
  configSheetOpen: boolean;
  configSheetTab: ConfigTabId;
  setConfigSheetOpen: (open: boolean, tab?: ConfigTabId) => void;
  activeModel: ActiveModelInfo | null;
  availableModels: ModelOption[];
  modelGroups: ModelGroup[];
  executionMode: ExecutionMode;
  modelsLoading: boolean;
  modelSwitching: boolean;
  modeSwitching: boolean;
  refreshModels: (sessionId?: string) => Promise<void>;
  selectModel: (selection: { modelId?: string; baseModelId?: string; effort?: string | null }) => Promise<boolean>;
  setExecutionMode: (mode: ExecutionMode) => Promise<boolean>;
  artifactsOpen: boolean;
  setArtifactsOpen: (open: boolean) => void;
  deleteProjectTarget: ProjectRecord | null;
  setDeleteProjectTarget: (project: ProjectRecord | null) => void;
  resolvedDiffKeys: Record<string, true>;
  markDiffResolved: (key: string) => void;
  previewPort: string | null;
  previewPath: string;
  previewNavNonce: number;
  setPreviewPort: (port: string | null, path?: string) => void;
  openPreviewForPort: (port: number, path?: string) => void;

  // Sessions & Events & WebSocket
  sessions: SessionRecord[];
  activeSessionId: string | null;
  sessionStatus: SessionStatus;
  wsState: WsConnState;
  events: BridgeEvent[];
  eventIdSet: Record<number, true>;
  lastEventId: number;
  sessionBusy: boolean;
  composerText: string;
  setComposerText: (text: string) => void;
  codeContext: CodeContextChip | null;
  setCodeContext: (chip: CodeContextChip | null) => void;
  attachContextAndOpenChat: (chip: CodeContextChip) => void;
  pendingCountOverride: number;
  serverPendingPermissions: PermissionRequestPayload[];
  serverPendingAuthoritative: boolean;
  permissionSyncInFlight: boolean;
  permissionSyncError: string | null;
  syncSessionState: (sessionId?: string, options?: { manual?: boolean }) => Promise<void>;

  // Files & Editor
  files: FileEntry[];
  filesLoading: boolean;
  filesDrawerOpen: boolean;
  setFilesDrawerOpen: (open: boolean) => void;
  activeFilePath: string | null;
  editorContent: string;
  savedContent: string;
  fileLoading: boolean;
  fileSaving: boolean;
  fileDirty: boolean;
  lineWrap: boolean;
  toggleLineWrap: () => void;
  setEditorContent: (content: string) => void;
  externalEditorRevision: number;

  // Actions
  bootstrap: () => Promise<void>;
  refreshUsage: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  selectProject: (projectId: string) => Promise<void>;
  addProject: (name: string) => Promise<ProjectRecord>;
  deleteProject: (project: ProjectRecord) => Promise<boolean>;
  applyExternalFileSave: (relPath: string, content: string, size?: number, modifiedAt?: string) => void;
  refreshFiles: (projectId?: string) => Promise<void>;
  openFile: (path: string, switchToCode?: boolean) => Promise<void>;
  saveActiveFile: () => Promise<void>;
  createNewFile: (path: string) => Promise<void>;
  createEntry: (path: string, kind: "file" | "dir") => Promise<boolean>;
  renameEntry: (from: string, to: string) => Promise<boolean>;
  deleteEntry: (path: string) => Promise<boolean>;
  refreshGitStatus: (projectNameOverride?: string) => Promise<void>;
  initializeGit: () => Promise<void>;
  stageGit: (input: { paths?: string[]; all?: boolean; action: "stage" | "unstage" }) => Promise<void>;
  commitGit: (message: string) => Promise<boolean>;
  switchOrCreateGitBranch: (name: string, create: boolean) => Promise<boolean>;
  pushGit: () => Promise<{ ok: boolean; error?: string; output?: string }>;
  pullGit: () => Promise<{ ok: boolean; error?: string; output?: string }>;
  rewindSession: (checkpointId: string) => Promise<void>;
  startNewSession: (projectId?: string) => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  sendPrompt: () => Promise<void>;
  sendPermissionResponse: (requestId: string, optionId: string) => boolean;
  cancelTurn: () => void;
  disconnectWs: () => void;
}

// Module-level WebSocket controller (never auto-resends prompts on reconnect)
let wsInstance: WebSocket | null = null;
let wsSessionId: string | null = null;
let wsReconnectTimer: number | null = null;
let wsReconnectAttempt = 0;
let wsManualClose = false;
let toastTimer: number | null = null;
let keepaliveTimer: number | null = null;
const KEEPALIVE_INTERVAL_MS = 60_000;

function syncKeepaliveTimer(status: SessionStatus): void {
  const shouldKeepAlive = status === "running" || status === "awaiting_approval";
  if (shouldKeepAlive) {
    if (keepaliveTimer === null) {
      keepaliveTimer = window.setInterval(() => {
        void sendKeepalive();
      }, KEEPALIVE_INTERVAL_MS);
    }
  } else if (keepaliveTimer !== null) {
    window.clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
}

function clearReconnectTimer(): void {
  if (wsReconnectTimer !== null) {
    window.clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
}

function closeActiveWs(): void {
  wsManualClose = true;
  clearReconnectTimer();
  if (wsInstance) {
    try {
      wsInstance.close(1000, "switch");
    } catch {
      // ignore
    }
    wsInstance = null;
  }
  wsSessionId = null;
}

function mergeEventsDedup(
  current: BridgeEvent[],
  currentSet: Record<number, true>,
  incoming: BridgeEvent[]
): { events: BridgeEvent[]; eventIdSet: Record<number, true>; maxId: number; changed: boolean } {
  let changed = false;
  let maxId = current.length > 0 ? (current[current.length - 1]?.event_id ?? 0) : 0;
  let nextSet = currentSet;
  let nextList = current;

  for (const evt of incoming) {
    if (nextSet[evt.event_id]) continue;
    if (!changed) {
      changed = true;
      nextSet = { ...currentSet };
      nextList = [...current];
    }
    nextSet[evt.event_id] = true;
    nextList.push(evt);
    if (evt.event_id > maxId) maxId = evt.event_id;
  }

  if (changed) {
    nextList.sort((a, b) => a.event_id - b.event_id);
  }
  return { events: nextList, eventIdSet: nextSet, maxId, changed };
}

function connectWsForSession(
  sessionId: string,
  get: () => IdeState,
  set: (partial: Partial<IdeState> | ((s: IdeState) => Partial<IdeState>)) => void
): void {
  if (wsSessionId === sessionId && wsInstance && wsInstance.readyState <= WebSocket.OPEN) {
    return;
  }

  closeActiveWs();
  wsManualClose = false;
  wsSessionId = sessionId;

  const openSocket = async () => {
    if (wsManualClose || wsSessionId !== sessionId) return;

    const state = get();
    const persistedId = await getLastEventId(sessionId);
    // Use the latest event ID we actually hold in memory so we never skip events missing from UI state
    const lastId = state.events.length > 0 ? Math.max(state.lastEventId, 0) : Math.min(persistedId, state.lastEventId);

    if (wsManualClose || wsSessionId !== sessionId) return;

    const url = buildWsUrl(sessionId, lastId);
    const socket = new WebSocket(url);
    wsInstance = socket;

    if (wsReconnectAttempt > 0) {
      set({ wsState: "reconnecting" });
    }

    socket.onopen = () => {
      if (wsInstance !== socket) return;
      wsReconnectAttempt = 0;
      set({ wsState: "connected" });
    };

    socket.onmessage = (ev) => {
      if (wsInstance !== socket) return;
      if (typeof ev.data !== "string") return;

      let frame: WsServerFrame;
      try {
        frame = JSON.parse(ev.data) as WsServerFrame;
      } catch {
        return;
      }

      if (frame.kind === "event") {
        const incoming: BridgeEvent = {
          event_id: frame.event_id,
          session_id: frame.session_id,
          type: frame.type,
          payload: frame.payload,
          created_at: frame.created_at,
        };

        set((prev) => {
          if (prev.activeSessionId !== frame.session_id) return {};
          const merged = mergeEventsDedup(prev.events, prev.eventIdSet, [incoming]);
          let nextStatus = prev.sessionStatus;
          let nextPending = prev.serverPendingPermissions;
          let nextSessions = prev.sessions;
          let nextActiveModel = prev.activeModel;
          let nextModelGroups = prev.modelGroups;
          let nextExecutionMode = prev.executionMode;
          if (frame.type === "session_status") {
            const p = frame.payload as { status?: SessionStatus } | null;
            if (p?.status) nextStatus = p.status;
          } else if (frame.type === "session_title_updated") {
            const p = frame.payload as { title?: string } | null;
            if (typeof p?.title === "string" && p.title.trim()) {
              nextSessions = prev.sessions.map((s) =>
                s.id === frame.session_id ? { ...s, title: p.title!.trim() } : s
              );
            }
          } else if (frame.type === "session_info_update") {
            const p = frame.payload as { title?: string; update?: { title?: string } } | null;
            const title =
              (typeof p?.title === "string" && p.title.trim()) ||
              (typeof p?.update?.title === "string" && p.update.title.trim()) ||
              "";
            if (title) {
              nextSessions = prev.sessions.map((s) =>
                s.id === frame.session_id ? { ...s, title } : s
              );
            }
          } else if (frame.type === "session_model_update") {
            const p = frame.payload as {
              model?: ActiveModelInfo | null;
              modelGroups?: ModelGroup[];
            } | null;
            if (p?.model && typeof p.model.label === "string") {
              nextActiveModel = p.model;
            }
            if (Array.isArray(p?.modelGroups) && p.modelGroups.length > 0) {
              nextModelGroups = p.modelGroups;
            }
          } else if (frame.type === "session_mode_update") {
            const p = frame.payload as { executionMode?: ExecutionMode } | null;
            if (
              p?.executionMode === "default" ||
              p?.executionMode === "auto" ||
              p?.executionMode === "always-proceed"
            ) {
              nextExecutionMode = p.executionMode;
            }
          } else if (frame.type === "session/request_permission") {
            const parsed = normalizePermissionRequest(frame.payload, frame.session_id);
            if (parsed) {
              nextPending = [
                ...prev.serverPendingPermissions.filter((x) => x.requestId !== parsed.requestId),
                parsed,
              ];
              nextStatus = "awaiting_approval";
            }
          } else if (frame.type === "permission_resolved") {
            const p = frame.payload as { requestId?: string } | null;
            if (p?.requestId) {
              nextPending = prev.serverPendingPermissions.filter(
                (x) => x.requestId !== p.requestId
              );
            }
          } else if (frame.type === "turn_complete" || frame.type === "turn_error") {
            nextPending = [];
          }
          const nextLast = Math.max(prev.lastEventId, merged.maxId);
          void setLastEventId(frame.session_id, nextLast);
          if (nextStatus !== prev.sessionStatus) {
            syncKeepaliveTimer(nextStatus);
          }
          return {
            events: merged.events,
            eventIdSet: merged.eventIdSet,
            lastEventId: nextLast,
            sessionStatus: nextStatus,
            sessions: nextSessions,
            activeModel: nextActiveModel,
            modelGroups: nextModelGroups,
            executionMode: nextExecutionMode,
            serverPendingPermissions: nextPending,
            pendingCountOverride: nextPending.length,
          };
        });

        // When a tool call finishes modifying files, quietly refresh file tree & git status
        if (frame.type === "tool_call_update") {
          const payload = frame.payload as { update?: { status?: string; kind?: string } } | null;
          const upd = payload?.update;
          if (upd?.status === "completed" && (upd.kind === "edit" || upd.kind === "write")) {
            void get().refreshFiles();
            void get().refreshGitStatus();
          }
        }
        if (frame.type === "session_rewound") {
          void get().refreshFiles();
          void get().refreshGitStatus();
          const activePath = get().activeFilePath;
          if (activePath) {
            const p = frame.payload as {
              modifiedFiles?: string[];
              restoredFiles?: string[];
              deletedFiles?: string[];
            } | null;
            if (p?.deletedFiles?.includes(activePath)) {
              set({
                activeFilePath: null,
                editorContent: "",
                savedContent: "",
                fileDirty: false,
              });
            } else if (
              p?.modifiedFiles?.includes(activePath) ||
              p?.restoredFiles?.includes(activePath)
            ) {
              void get().openFile(activePath, false);
            }
          }
        }
      } else if (frame.kind === "replay_complete") {
        const replayedPending = Array.isArray(frame.pendingPermissions)
          ? frame.pendingPermissions
              .map((raw) => normalizePermissionRequest(raw, frame.sessionId))
              .filter((x): x is PermissionRequestPayload => x !== null)
          : [];
        const needsResync =
          frame.status === "awaiting_approval" && replayedPending.length === 0;
        set((prev) => {
          if (prev.activeSessionId !== frame.sessionId) return {};
          const nextLast = Math.max(prev.lastEventId, frame.latestEventId);
          void setLastEventId(frame.sessionId, nextLast);
          syncKeepaliveTimer(frame.status);
          return {
            sessionStatus: frame.status,
            lastEventId: nextLast,
            serverPendingPermissions: replayedPending,
            serverPendingAuthoritative: Array.isArray(frame.pendingPermissions),
            pendingCountOverride: replayedPending.length || frame.pendingPermissionRequestIds.length,
            permissionSyncError: null,
            ...(frame.model ? { activeModel: frame.model } : {}),
            ...(frame.executionMode ? { executionMode: frame.executionMode } : {}),
          };
        });
        if (needsResync) {
          void get().syncSessionState(frame.sessionId);
        }
      } else if (frame.kind === "error") {
        get().showToast("err", frame.message);
      }
    };

    socket.onclose = () => {
      if (wsInstance !== socket) return;
      wsInstance = null;
      if (wsManualClose || wsSessionId !== sessionId) return;

      wsReconnectAttempt += 1;
      const delayMs = Math.min(1000 * Math.pow(1.6, wsReconnectAttempt - 1), 15_000);
      set({ wsState: wsReconnectAttempt <= 6 ? "reconnecting" : "offline" });
      clearReconnectTimer();
      wsReconnectTimer = window.setTimeout(() => {
        void openSocket();
      }, delayMs);
    };

    socket.onerror = () => {
      // onclose handles backoff & reconnect
    };
  };

  void openSocket();
}

export const useIdeStore = create<IdeState>((set, get) => ({
  activeTab: "chat",
  diffSubTab: "diffs",
  setActiveTab: (activeTab) => set({ activeTab }),
  setDiffSubTab: (diffSubTab) => set({ diffSubTab }),

  projects: [],
  activeProjectId: null,
  bridgeReachable: false,
  authenticated: null,
  authModalOpen: false,
  setAuthModalOpen: (authModalOpen) => set({ authModalOpen }),
  refreshHealthAndUsage: async () => {
    try {
      const health = await fetchHealth();
      set({
        bridgeReachable: Boolean(health.ok),
        authenticated: Boolean(health.authenticated),
      });
      if (health.ok) {
        void get().refreshUsage();
      }
    } catch {
      // Keep prior state on transient failure
    }
  },
  usage: null,
  usageLoading: false,
  usageError: null,
  projectModalOpen: false,
  setProjectModalOpen: (projectModalOpen) => set({ projectModalOpen }),
  toast: null,
  showToast: (kind, message) => {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    set({ toast: { kind, message } });
    toastTimer = window.setTimeout(() => {
      set({ toast: null });
      toastTimer = null;
    }, 3600);
  },
  clearToast: () => set({ toast: null }),

  gitStatus: null,
  gitLoading: false,
  gitSheetOpen: false,
  setGitSheetOpen: (gitSheetOpen) => {
    set({ gitSheetOpen });
    if (gitSheetOpen) {
      void get().refreshGitStatus();
    }
  },

  processes: [],
  processSheetOpen: false,
  processSheetFocusId: null,
  setProcessSheetOpen: (processSheetOpen, focusId = null) => {
    set({ processSheetOpen, processSheetFocusId: processSheetOpen ? focusId : null });
    if (processSheetOpen) {
      void get().refreshProcesses();
    }
  },
  refreshProcesses: async () => {
    try {
      const list = await fetchProcesses();
      set({ processes: list });
    } catch {
      // Keep previous list on transient network blips
    }
  },
  configSheetOpen: false,
  configSheetTab: "env",
  setConfigSheetOpen: (configSheetOpen, tab) =>
    set((s) => ({
      configSheetOpen,
      configSheetTab: tab ?? (configSheetOpen ? "env" : s.configSheetTab),
    })),
  activeModel: null,
  availableModels: [],
  modelGroups: [],
  executionMode: "default",
  modelsLoading: false,
  modelSwitching: false,
  modeSwitching: false,
  refreshModels: async (sessionIdOverride) => {
    const sid = sessionIdOverride ?? get().activeSessionId ?? undefined;
    set({ modelsLoading: true });
    try {
      const res = await fetchModels(sid);
      set((s) => ({
        availableModels: Array.isArray(res.models) ? res.models : s.availableModels,
        modelGroups:
          Array.isArray(res.modelGroups) && res.modelGroups.length > 0
            ? res.modelGroups
            : s.modelGroups,
        activeModel: res.activeModel ?? s.activeModel,
        executionMode: res.executionMode ?? s.executionMode,
        modelsLoading: false,
      }));
    } catch {
      set({ modelsLoading: false });
    }
  },
  selectModel: async (selection) => {
    const sessionId = get().activeSessionId;
    set({ modelSwitching: true });
    try {
      const res = sessionId
        ? await setSessionModel(sessionId, selection)
        : await setPreferredModel(selection);
      set((s) => ({
        activeModel: res.model,
        modelGroups:
          Array.isArray(res.modelGroups) && res.modelGroups.length > 0
            ? res.modelGroups
            : s.modelGroups,
        modelSwitching: false,
      }));
      get().showToast(
        "ok",
        `Model set to ${res.model.family || res.model.label}${res.model.effort ? ` (${res.model.effort})` : ""}`
      );
      return true;
    } catch (err) {
      set({ modelSwitching: false });
      get().showToast("err", err instanceof Error ? err.message : "Failed to switch model");
      return false;
    }
  },
  setExecutionMode: async (mode) => {
    const sessionId = get().activeSessionId;
    set({ modeSwitching: true });
    try {
      const res = await setExecutionModeApi(mode, sessionId);
      set({ executionMode: res.executionMode, modeSwitching: false });
      const label =
        res.executionMode === "auto"
          ? "Auto mode enabled"
          : res.executionMode === "always-proceed"
            ? "Always Proceed enabled"
            : "Request Review enabled";
      get().showToast("ok", label);
      return true;
    } catch (err) {
      set({ modeSwitching: false });
      get().showToast("err", err instanceof Error ? err.message : "Failed to update mode");
      return false;
    }
  },
  artifactsOpen: false,
  setArtifactsOpen: (artifactsOpen) => set({ artifactsOpen }),
  deleteProjectTarget: null,
  setDeleteProjectTarget: (deleteProjectTarget) => set({ deleteProjectTarget }),
  resolvedDiffKeys: {},
  markDiffResolved: (key) =>
    set((s) => ({
      resolvedDiffKeys: { ...s.resolvedDiffKeys, [key]: true },
    })),
  previewPort: null,
  previewPath: "/",
  previewNavNonce: 0,
  setPreviewPort: (previewPort, path = "/") =>
    set({ previewPort, previewPath: path.startsWith("/") ? path : `/${path}` }),
  openPreviewForPort: (port, path = "/") =>
    set((s) => ({
      previewPort: String(port),
      previewPath: path && path.trim() ? (path.trim().startsWith("/") ? path.trim() : `/${path.trim()}`) : "/",
      previewNavNonce: s.previewNavNonce + 1,
      processSheetOpen: false,
      activeTab: "diffs",
      diffSubTab: "preview",
    })),

  sessions: [],
  activeSessionId: null,
  sessionStatus: "idle",
  wsState: "offline",
  events: [],
  eventIdSet: {},
  lastEventId: 0,
  sessionBusy: false,
  composerText: "",
  setComposerText: (composerText) => set({ composerText }),
  codeContext: null,
  setCodeContext: (codeContext) => set({ codeContext }),
  attachContextAndOpenChat: (chip) =>
    set({
      codeContext: chip,
      activeTab: "chat",
    }),
  pendingCountOverride: 0,
  serverPendingPermissions: [],
  serverPendingAuthoritative: false,
  permissionSyncInFlight: false,
  permissionSyncError: null,
  syncSessionState: async (sessionIdOverride, options) => {
    const sessionId = sessionIdOverride ?? get().activeSessionId;
    if (!sessionId || get().permissionSyncInFlight) return;
    set({ permissionSyncInFlight: true, permissionSyncError: null });
    try {
      const snapshot = await fetchSessionState(sessionId);
      if (get().activeSessionId !== sessionId) return;

      const normalizedPending = Array.isArray(snapshot.pendingPermissions)
        ? snapshot.pendingPermissions
            .map((raw) => normalizePermissionRequest(raw, sessionId))
            .filter((x): x is PermissionRequestPayload => x !== null)
        : [];

      const currentLast = get().lastEventId;
      let mergedEvents = get().events;
      let mergedSet = get().eventIdSet;
      let nextLast = Math.max(currentLast, snapshot.latestEventId);

      if (snapshot.latestEventId > currentLast) {
        const page = await fetchSessionEvents(sessionId, currentLast, 500).catch(() => null);
        if (page && get().activeSessionId === sessionId && page.events.length > 0) {
          const merged = mergeEventsDedup(mergedEvents, mergedSet, page.events);
          mergedEvents = merged.events;
          mergedSet = merged.eventIdSet;
          nextLast = Math.max(nextLast, merged.maxId);
        }
      }

      // Strictly derive status from live pendingPermissions so "Syncing approval..." never sticks.
      const effectiveStatus: SessionStatus =
        normalizedPending.length > 0
          ? "awaiting_approval"
          : snapshot.status === "awaiting_approval"
            ? "idle"
            : snapshot.status;

      syncKeepaliveTimer(effectiveStatus);
      void setLastEventId(sessionId, nextLast);
      set({
        events: mergedEvents,
        eventIdSet: mergedSet,
        lastEventId: nextLast,
        sessionStatus: effectiveStatus,
        serverPendingPermissions: normalizedPending,
        serverPendingAuthoritative: true,
        pendingCountOverride: normalizedPending.length,
        permissionSyncError: null,
        ...(snapshot.model ? { activeModel: snapshot.model } : {}),
        ...(snapshot.executionMode ? { executionMode: snapshot.executionMode } : {}),
        ...(snapshot.session?.title
          ? {
              sessions: get().sessions.map((s) =>
                s.id === sessionId ? { ...s, title: snapshot.session.title } : s
              ),
            }
          : {}),
      });

      if (options?.manual && normalizedPending.length === 0) {
        get().showToast("info", "Synced — no pending approval.");
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Failed to sync approval state.";
      set({ permissionSyncError: message });
      if (options?.manual) {
        get().showToast("err", message);
      }
    } finally {
      set({ permissionSyncInFlight: false });
    }
  },

  files: [],
  filesLoading: false,
  filesDrawerOpen: false,
  setFilesDrawerOpen: (filesDrawerOpen) => set({ filesDrawerOpen }),
  activeFilePath: null,
  editorContent: "",
  savedContent: "",
  fileLoading: false,
  fileSaving: false,
  fileDirty: false,
  lineWrap: true,
  toggleLineWrap: () => set((s) => ({ lineWrap: !s.lineWrap })),
  setEditorContent: (editorContent) =>
    set((s) => ({
      editorContent,
      fileDirty: editorContent !== s.savedContent,
    })),
  externalEditorRevision: 0,

  bootstrap: async () => {
    let healthy = false;
    let authenticated: boolean | null = null;
    try {
      const health = await fetchHealth();
      healthy = Boolean(health.ok);
      authenticated = Boolean(health.authenticated);
    } catch {
      healthy = false;
      authenticated = null;
    }
    set({ bridgeReachable: healthy, authenticated, wsState: healthy ? "ready" : "offline" });

    if (healthy) {
      void get().refreshUsage();
      void get().refreshProcesses();
      void get().refreshModels();
    }

    try {
      const projects = await fetchProjects();
      set({ projects, bridgeReachable: true });

      const storedProjectId = await getStoredActiveProjectId();
      const targetProject =
        projects.find((p) => p.id === storedProjectId) ?? projects[0] ?? null;

      if (targetProject) {
        await get().selectProject(targetProject.id);
      } else {
        set({ wsState: healthy ? "ready" : "offline" });
      }
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to connect to bridge");
      set({ bridgeReachable: false, wsState: "offline" });
    }
  },

  refreshUsage: async () => {
    set({ usageLoading: true, usageError: null });
    try {
      const usage = await fetchUsage();
      set({ usage, usageLoading: false });
    } catch (err) {
      set({
        usageLoading: false,
        usageError: err instanceof Error ? err.message : "Usage unavailable",
      });
    }
  },

  refreshProjects: async () => {
    const projects = await fetchProjects();
    set({ projects });
  },

  selectProject: async (projectId) => {
    closeActiveWs();
    syncKeepaliveTimer("idle");
    void setStoredActiveProjectId(projectId);

    set({
      activeProjectId: projectId,
      activeSessionId: null,
      sessions: [],
      events: [],
      eventIdSet: {},
      lastEventId: 0,
      sessionStatus: "idle",
      serverPendingPermissions: [],
      serverPendingAuthoritative: false,
      permissionSyncError: null,
      pendingCountOverride: 0,
      resolvedDiffKeys: {},
      wsState: get().bridgeReachable ? "ready" : "offline",
      activeFilePath: null,
      editorContent: "",
      savedContent: "",
      fileDirty: false,
      gitStatus: null,
    });

    // Hydrate cached file tree immediately for snappy mobile load
    const cachedTree = await getCachedTree(projectId);
    if (cachedTree && get().activeProjectId === projectId) {
      set({ files: cachedTree });
    }

    const activeProj = get().projects.find((p) => p.id === projectId);
    await Promise.all([
      get().refreshFiles(projectId),
      activeProj ? get().refreshGitStatus(activeProj.name) : Promise.resolve(),
    ]);

    try {
      const sessions = await fetchSessions(projectId);
      if (get().activeProjectId !== projectId) return;
      set({ sessions });

      const storedSessionId = await getStoredActiveSessionId(projectId);
      const preferred =
        sessions.find((s) => s.id === storedSessionId) ?? sessions[0] ?? null;
      if (preferred) {
        await get().selectSession(preferred.id);
      }
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to load sessions");
    }
  },

  addProject: async (name) => {
    const project = await createProject(name.trim());
    await get().refreshProjects();
    await get().selectProject(project.id);
    set({ projectModalOpen: false });
    get().showToast("ok", `Created project ${project.name}`);
    return project;
  },

  deleteProject: async (project) => {
    try {
      await deleteProjectApi(project.name);
      void removeCachedProject(project.id);
      const wasActive = get().activeProjectId === project.id;
      if (wasActive) {
        closeActiveWs();
        syncKeepaliveTimer("idle");
      }
      await get().refreshProjects();
      void get().refreshProcesses();
      set({ deleteProjectTarget: null });

      if (wasActive) {
        const nextProject = get().projects[0] ?? null;
        if (nextProject) {
          await get().selectProject(nextProject.id);
        } else {
          set({
            activeProjectId: null,
            activeSessionId: null,
            sessions: [],
            events: [],
            eventIdSet: {},
            lastEventId: 0,
            sessionStatus: "idle",
            files: [],
            activeFilePath: null,
            editorContent: "",
            savedContent: "",
            fileDirty: false,
            gitStatus: null,
            resolvedDiffKeys: {},
            wsState: get().bridgeReachable ? "ready" : "offline",
          });
        }
      }
      get().showToast("ok", `Deleted project ${project.name}`);
      return true;
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to delete project");
      return false;
    }
  },

  applyExternalFileSave: (relPath, content, size, modifiedAt) => {
    const projectId = get().activeProjectId;
    if (projectId) {
      void setCachedFile({
        projectId,
        path: relPath,
        content,
        size: size ?? content.length,
        modifiedAt: modifiedAt ?? new Date().toISOString(),
      });
    }
    if (get().activeFilePath === relPath) {
      set((s) => ({
        editorContent: content,
        savedContent: content,
        fileDirty: false,
        externalEditorRevision: s.externalEditorRevision + 1,
      }));
    }
  },

  refreshFiles: async (projectIdOverride) => {
    const projectId = projectIdOverride ?? get().activeProjectId;
    if (!projectId) return;
    set({ filesLoading: true });
    try {
      const entries = await fetchFiles(projectId, 5);
      if (get().activeProjectId !== projectId) return;
      set({ files: entries, filesLoading: false });
      void setCachedTree(projectId, entries);
    } catch (err) {
      set({ filesLoading: false });
      get().showToast("err", err instanceof Error ? err.message : "Failed to load files");
    }
  },

  openFile: async (path, switchToCode = false) => {
    const projectId = get().activeProjectId;
    if (!projectId) return;

    if (switchToCode) set({ activeTab: "code" });
    set({ filesDrawerOpen: false, activeFilePath: path, fileLoading: true });

    // Instant read cache hit via idb-keyval
    const cached = await getCachedFile(projectId, path);
    if (cached && get().activeProjectId === projectId && get().activeFilePath === path) {
      set((s) => ({
        editorContent: cached.content,
        savedContent: cached.content,
        fileDirty: false,
        externalEditorRevision: s.externalEditorRevision + 1,
      }));
    }

    try {
      const fresh = await fetchFile(projectId, path);
      if (get().activeProjectId !== projectId || get().activeFilePath !== path) return;
      void setCachedFile(fresh);
      set((s) => ({
        editorContent: fresh.content,
        savedContent: fresh.content,
        fileDirty: false,
        fileLoading: false,
        externalEditorRevision: s.externalEditorRevision + 1,
      }));
    } catch (err) {
      set({ fileLoading: false });
      if (!cached) {
        get().showToast("err", err instanceof Error ? err.message : "Failed to open file");
      }
    }
  },

  saveActiveFile: async () => {
    const { activeProjectId, activeFilePath, editorContent } = get();
    if (!activeProjectId || !activeFilePath) return;

    set({ fileSaving: true });
    try {
      const res = await saveFile(activeProjectId, activeFilePath, editorContent);
      void setCachedFile({
        projectId: activeProjectId,
        path: res.path,
        content: editorContent,
        size: res.size,
        modifiedAt: res.modifiedAt,
      });
      set({
        savedContent: editorContent,
        fileDirty: false,
        fileSaving: false,
      });
      get().showToast("ok", `Saved ${res.path}`);
      void get().refreshFiles(activeProjectId);
      void get().refreshGitStatus();
    } catch (err) {
      set({ fileSaving: false });
      get().showToast("err", err instanceof Error ? err.message : "Save failed");
    }
  },

  createNewFile: async (rawPath) => {
    await get().createEntry(rawPath, "file");
  },

  createEntry: async (rawPath, kind) => {
    const projectId = get().activeProjectId;
    const cleaned = rawPath.trim().replace(/^\/+/, "");
    if (!projectId || !cleaned) return false;
    try {
      const res = await createFileEntry(projectId, cleaned, kind, "");
      await get().refreshFiles(projectId);
      void get().refreshGitStatus();
      if (kind === "file") {
        await get().openFile(res.path, true);
      }
      get().showToast("ok", `Created ${kind === "dir" ? "folder" : "file"} ${res.path}`);
      return true;
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : `Failed to create ${kind}`);
      return false;
    }
  },

  renameEntry: async (from, to) => {
    const projectId = get().activeProjectId;
    const cleanedTo = to.trim().replace(/^\/+/, "");
    if (!projectId || !from || !cleanedTo) return false;
    try {
      const res = await renameFileEntry(projectId, from, cleanedTo);
      void removeCachedFilesByPrefix(projectId, from);

      const activePath = get().activeFilePath;
      if (activePath === from) {
        set({ activeFilePath: res.to });
      } else if (activePath && activePath.startsWith(`${from}/`)) {
        set({ activeFilePath: `${res.to}${activePath.slice(from.length)}` });
      }

      await get().refreshFiles(projectId);
      void get().refreshGitStatus();
      get().showToast("ok", `Renamed to ${res.to}`);
      return true;
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to rename");
      return false;
    }
  },

  deleteEntry: async (path) => {
    const projectId = get().activeProjectId;
    if (!projectId || !path) return false;
    try {
      await deleteFileEntry(projectId, path);
      void removeCachedFile(projectId, path);
      void removeCachedFilesByPrefix(projectId, path);

      const activePath = get().activeFilePath;
      if (activePath === path || (activePath && activePath.startsWith(`${path}/`))) {
        set({
          activeFilePath: null,
          editorContent: "",
          savedContent: "",
          fileDirty: false,
        });
      }

      await get().refreshFiles(projectId);
      void get().refreshGitStatus();
      get().showToast("ok", `Deleted ${path}`);
      return true;
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to delete");
      return false;
    }
  },

  refreshGitStatus: async (projectNameOverride) => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    const projectName = projectNameOverride ?? proj?.name;
    if (!projectName) return;
    set({ gitLoading: true });
    try {
      const status = await fetchGitStatus(projectName);
      if (projectNameOverride && get().projects.find((p) => p.id === get().activeProjectId)?.name !== projectName) {
        return;
      }
      set({ gitStatus: status, gitLoading: false });
    } catch {
      set({ gitLoading: false });
    }
  },

  initializeGit: async () => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    if (!proj) return;
    set({ gitLoading: true });
    try {
      const res = await initGitRepo(proj.name);
      set({ gitStatus: res.status, gitLoading: false });
      void get().refreshFiles(proj.id);
      get().showToast(
        "ok",
        res.createdGitignore
          ? "Git initialized with default .gitignore"
          : "Git repository initialized"
      );
    } catch (err) {
      set({ gitLoading: false });
      get().showToast("err", err instanceof Error ? err.message : "Git init failed");
    }
  },

  stageGit: async (input) => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    if (!proj) return;
    set({ gitLoading: true });
    try {
      const res = await gitStage(proj.name, input);
      set({ gitStatus: res.status, gitLoading: false });
    } catch (err) {
      set({ gitLoading: false });
      get().showToast("err", err instanceof Error ? err.message : "Stage update failed");
    }
  },

  commitGit: async (message) => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    if (!proj) return false;
    set({ gitLoading: true });
    try {
      const res = await gitCommit(proj.name, message);
      set({ gitStatus: res.status, gitLoading: false });
      get().showToast("ok", `Committed ${res.commitHash.slice(0, 7)}`);
      return true;
    } catch (err) {
      set({ gitLoading: false });
      get().showToast("err", err instanceof Error ? err.message : "Commit failed");
      return false;
    }
  },

  switchOrCreateGitBranch: async (name, create) => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    if (!proj) return false;
    set({ gitLoading: true });
    try {
      const res = await gitBranch(proj.name, name, create);
      set({ gitStatus: res.status, gitLoading: false });
      await get().refreshFiles(proj.id);
      const activePath = get().activeFilePath;
      if (activePath) void get().openFile(activePath, false);
      get().showToast("ok", `${create ? "Created" : "Switched to"} branch ${res.branch}`);
      return true;
    } catch (err) {
      set({ gitLoading: false });
      get().showToast("err", err instanceof Error ? err.message : "Branch switch failed");
      return false;
    }
  },

  pushGit: async () => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    if (!proj) return { ok: false, error: "No project selected." };
    set({ gitLoading: true });
    try {
      const res = await gitPush(proj.name);
      set({ gitStatus: res.status, gitLoading: false });
      get().showToast("ok", "Pushed to remote");
      return { ok: true, output: res.output };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Push failed";
      set({ gitLoading: false });
      return { ok: false, error: message };
    }
  },

  pullGit: async () => {
    const proj = get().projects.find((p) => p.id === get().activeProjectId);
    if (!proj) return { ok: false, error: "No project selected." };
    set({ gitLoading: true });
    try {
      const res = await gitPull(proj.name);
      set({ gitStatus: res.status, gitLoading: false });
      void get().refreshFiles(proj.id);
      get().showToast("ok", "Pulled from remote");
      return { ok: true, output: res.output };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Pull failed";
      set({ gitLoading: false });
      return { ok: false, error: message };
    }
  },

  rewindSession: async (checkpointId) => {
    const sessionId = get().activeSessionId;
    const projectId = get().activeProjectId;
    if (!sessionId || !projectId) {
      throw new Error("No active session.");
    }
    const res = await rewindToCheckpoint(sessionId, checkpointId);
    const { modifiedFiles, restoredFiles, deletedFiles } = res.rewound;

    for (const p of [...modifiedFiles, ...restoredFiles, ...deletedFiles]) {
      void removeCachedFile(projectId, p);
    }

    await get().refreshFiles(projectId);
    void get().refreshGitStatus();

    const activePath = get().activeFilePath;
    if (activePath) {
      if (deletedFiles.includes(activePath)) {
        set({
          activeFilePath: null,
          editorContent: "",
          savedContent: "",
          fileDirty: false,
        });
      } else if (modifiedFiles.includes(activePath) || restoredFiles.includes(activePath)) {
        await get().openFile(activePath, false);
      }
    }

    const total = modifiedFiles.length + restoredFiles.length + deletedFiles.length;
    get().showToast(
      "ok",
      total > 0 ? `Rewound ${total} file${total === 1 ? "" : "s"}` : "Workspace already matches checkpoint"
    );
  },

  startNewSession: async (projectIdOverride) => {
    const projectId = projectIdOverride ?? get().activeProjectId;
    if (!projectId) {
      get().showToast("err", "Select or create a project first.");
      return;
    }

    set({ sessionBusy: true, wsState: "reconnecting" });
    try {
      const session = await createOrResumeSession({ projectId });
      void setStoredActiveSessionId(projectId, session.id);
      set((s) => ({
        sessions: [session, ...s.sessions.filter((x) => x.id !== session.id)],
        activeSessionId: session.id,
        events: [],
        eventIdSet: {},
        lastEventId: 0,
        sessionStatus: session.status,
        serverPendingPermissions: [],
        serverPendingAuthoritative: true,
        pendingCountOverride: 0,
        sessionBusy: false,
      }));
      connectWsForSession(session.id, get, set);
    } catch (err) {
      set({ sessionBusy: false, wsState: "offline" });
      get().showToast("err", err instanceof Error ? err.message : "Failed to start session");
    }
  },

  selectSession: async (sessionId) => {
    const projectId = get().activeProjectId;
    if (!projectId) return;

    closeActiveWs();
    syncKeepaliveTimer("idle");
    void setStoredActiveSessionId(projectId, sessionId);
    set({
      activeSessionId: sessionId,
      events: [],
      eventIdSet: {},
      lastEventId: 0,
      serverPendingPermissions: [],
      serverPendingAuthoritative: false,
      permissionSyncError: null,
      pendingCountOverride: 0,
      resolvedDiffKeys: {},
      wsState: "reconnecting",
      sessionBusy: true,
    });

    try {
      // Hydrate persisted SQLite history across pages plus authoritative pending permissions
      const statePromise = fetchSessionState(sessionId).catch(() => null);
      let after = 0;
      let allEvents: BridgeEvent[] = [];
      let hasMore = true;
      let safetyPages = 0;
      while (hasMore && safetyPages < 10) {
        const page = await fetchSessionEvents(sessionId, after, 500);
        if (get().activeSessionId !== sessionId) return;
        allEvents = allEvents.concat(page.events);
        after = page.latestEventId;
        hasMore = page.hasMore && page.events.length > 0;
        safetyPages += 1;
        if (page.events.length === 0) break;
      }

      const snapshot = await statePromise;
      if (get().activeSessionId !== sessionId) return;
      const snapshotPending = Array.isArray(snapshot?.pendingPermissions)
        ? snapshot.pendingPermissions
            .map((raw) => normalizePermissionRequest(raw, sessionId))
            .filter((x): x is PermissionRequestPayload => x !== null)
        : [];

      const merged = mergeEventsDedup([], {}, allEvents);
      const sessionMeta = get().sessions.find((s) => s.id === sessionId);
      const rawStatus = snapshot?.status ?? sessionMeta?.status ?? "idle";
      const resolvedStatus: SessionStatus =
        snapshotPending.length > 0
          ? "awaiting_approval"
          : snapshot && rawStatus === "awaiting_approval"
            ? "idle"
            : rawStatus;
      syncKeepaliveTimer(resolvedStatus);
      set({
        events: merged.events,
        eventIdSet: merged.eventIdSet,
        lastEventId: merged.maxId,
        sessionStatus: resolvedStatus,
        serverPendingPermissions: snapshotPending,
        serverPendingAuthoritative: Boolean(snapshot && Array.isArray(snapshot.pendingPermissions)),
        permissionSyncError: null,
        pendingCountOverride: snapshotPending.length,
        sessionBusy: false,
        ...(snapshot?.model ? { activeModel: snapshot.model } : {}),
        ...(snapshot?.executionMode ? { executionMode: snapshot.executionMode } : {}),
        ...(snapshot?.session?.title
          ? {
              sessions: get().sessions.map((s) =>
                s.id === sessionId ? { ...s, title: snapshot.session.title } : s
              ),
            }
          : {}),
      });
      void setLastEventId(sessionId, merged.maxId);

      // Ensure live WebSocket connection starts right after hydrated event_id
      connectWsForSession(sessionId, get, set);
    } catch (err) {
      set({ sessionBusy: false, wsState: "offline" });
      get().showToast("err", err instanceof Error ? err.message : "Failed to load session");
    }
  },

  sendPrompt: async () => {
    const rawText = get().composerText.trim();
    const chip = get().codeContext;
    if (!rawText && !chip) return;

    const projectId = get().activeProjectId;
    if (!projectId) {
      get().showToast("err", "Create or select a project first.");
      return;
    }

    // Lazily start a new session if none is active
    if (!get().activeSessionId) {
      await get().startNewSession(projectId);
      if (!get().activeSessionId) return;
    }

    const sessionId = get().activeSessionId!;

    // Wait briefly if WS is still connecting (do NOT retry prompts on error)
    if (!wsInstance || wsInstance.readyState !== WebSocket.OPEN) {
      try {
        await createOrResumeSession({ projectId, sessionId });
      } catch {
        // Ignore; WS will surface real state
      }
      connectWsForSession(sessionId, get, set);
      const connected = await new Promise<boolean>((resolve) => {
        const start = Date.now();
        const timer = window.setInterval(() => {
          if (wsInstance && wsInstance.readyState === WebSocket.OPEN) {
            window.clearInterval(timer);
            resolve(true);
          } else if (Date.now() - start > 6000) {
            window.clearInterval(timer);
            resolve(false);
          }
        }, 100);
      });
      if (!connected || !wsInstance || wsInstance.readyState !== WebSocket.OPEN) {
        get().showToast("err", "WebSocket is not connected. Try again.");
        return;
      }
    }

    const composed = chip
      ? chip.kind === "process_error"
        ? `${chip.title || "Dev server error logs"}:\n\`\`\`\n${chip.snippet}\n\`\`\`\n\n${rawText || "Please diagnose these errors and suggest or apply a fix."}`
        : chip.kind === "browser_error"
          ? `${chip.title || "Browser runtime errors"}:\n\`\`\`\n${chip.snippet}\n\`\`\`\n\n${rawText || "Please diagnose these browser runtime errors and suggest or apply a fix."}`
          : `Context from \`${chip.filePath}:${chip.startLine}-${chip.endLine}\`:\n\`\`\`\n${chip.snippet}\n\`\`\`\n\n${rawText || "Please inspect this code snippet."}`
      : rawText;

    wsInstance.send(JSON.stringify({ type: "prompt", text: composed }));
    const optimisticTitle = deriveChatTitle(rawText || composed);
    set((s) => ({
      composerText: "",
      codeContext: null,
      sessions: optimisticTitle
        ? s.sessions.map((sess) =>
            sess.id === sessionId && isGenericChatTitle(sess.title)
              ? { ...sess, title: optimisticTitle, updated_at: Date.now() }
              : sess
          )
        : s.sessions,
    }));
  },

  sendPermissionResponse: (requestId, optionId) => {
    if (!wsInstance || wsInstance.readyState !== WebSocket.OPEN) {
      get().showToast("err", "Connection lost. Reconnecting before approving...");
      const sessionId = get().activeSessionId;
      if (sessionId) {
        connectWsForSession(sessionId, get, set);
        void get().syncSessionState(sessionId);
      }
      return false;
    }
    try {
      wsInstance.send(
        JSON.stringify({
          type: "permission_response",
          requestId,
          optionId,
        })
      );
      return true;
    } catch {
      get().showToast("err", "Failed to send approval. Please retry.");
      return false;
    }
  },

  cancelTurn: () => {
    if (!wsInstance || wsInstance.readyState !== WebSocket.OPEN) {
      get().showToast("err", "Connection lost. Syncing session state...");
      void get().syncSessionState();
      return;
    }
    wsInstance.send(JSON.stringify({ type: "cancel" }));
  },

  disconnectWs: () => {
    closeActiveWs();
    syncKeepaliveTimer("idle");
    set({ wsState: get().bridgeReachable ? "ready" : "offline" });
  },
}));
