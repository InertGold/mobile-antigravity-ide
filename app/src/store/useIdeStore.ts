import { create } from "zustand";
import {
  buildWsUrl,
  createOrResumeSession,
  createProject,
  fetchFile,
  fetchFiles,
  fetchProjects,
  fetchSessionEvents,
  fetchSessions,
  fetchUsage,
  saveFile,
} from "../lib/api.ts";
import {
  getCachedFile,
  getCachedTree,
  getLastEventId,
  getStoredActiveProjectId,
  getStoredActiveSessionId,
  setCachedFile,
  setCachedTree,
  setLastEventId,
  setStoredActiveProjectId,
  setStoredActiveSessionId,
} from "../lib/cache.ts";
import type {
  BridgeEvent,
  CodeContextChip,
  DiffSubTab,
  FileEntry,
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
  usage: UsageResponse | null;
  usageLoading: boolean;
  usageError: string | null;
  projectModalOpen: boolean;
  setProjectModalOpen: (open: boolean) => void;
  toast: { kind: "info" | "ok" | "err"; message: string } | null;
  showToast: (kind: "info" | "ok" | "err", message: string) => void;
  clearToast: () => void;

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
  refreshFiles: (projectId?: string) => Promise<void>;
  openFile: (path: string, switchToCode?: boolean) => Promise<void>;
  saveActiveFile: () => Promise<void>;
  createNewFile: (path: string) => Promise<void>;
  startNewSession: (projectId?: string) => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  sendPrompt: () => Promise<void>;
  sendPermissionResponse: (requestId: string, optionId: string) => void;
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
          if (frame.type === "session_status") {
            const p = frame.payload as { status?: SessionStatus } | null;
            if (p?.status) nextStatus = p.status;
          }
          const nextLast = Math.max(prev.lastEventId, merged.maxId);
          void setLastEventId(frame.session_id, nextLast);
          return {
            events: merged.events,
            eventIdSet: merged.eventIdSet,
            lastEventId: nextLast,
            sessionStatus: nextStatus,
          };
        });

        // When a tool call finishes modifying files, quietly refresh file tree
        if (frame.type === "tool_call_update") {
          const payload = frame.payload as { update?: { status?: string; kind?: string } } | null;
          const upd = payload?.update;
          if (upd?.status === "completed" && (upd.kind === "edit" || upd.kind === "write")) {
            void get().refreshFiles();
          }
        }
      } else if (frame.kind === "replay_complete") {
        set((prev) => {
          if (prev.activeSessionId !== frame.sessionId) return {};
          const nextLast = Math.max(prev.lastEventId, frame.latestEventId);
          void setLastEventId(frame.sessionId, nextLast);
          return {
            sessionStatus: frame.status,
            lastEventId: nextLast,
            pendingCountOverride: frame.pendingPermissionRequestIds.length,
          };
        });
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
    void get().refreshUsage();
    try {
      const projects = await fetchProjects();
      set({ projects });

      const storedProjectId = await getStoredActiveProjectId();
      const targetProject =
        projects.find((p) => p.id === storedProjectId) ?? projects[0] ?? null;

      if (targetProject) {
        await get().selectProject(targetProject.id);
      } else {
        set({ wsState: "offline" });
      }
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to connect to bridge");
      set({ wsState: "offline" });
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
    void setStoredActiveProjectId(projectId);

    set({
      activeProjectId: projectId,
      activeSessionId: null,
      sessions: [],
      events: [],
      eventIdSet: {},
      lastEventId: 0,
      sessionStatus: "idle",
      wsState: "offline",
      activeFilePath: null,
      editorContent: "",
      savedContent: "",
      fileDirty: false,
    });

    // Hydrate cached file tree immediately for snappy mobile load
    const cachedTree = await getCachedTree(projectId);
    if (cachedTree && get().activeProjectId === projectId) {
      set({ files: cachedTree });
    }

    await get().refreshFiles(projectId);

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
    } catch (err) {
      set({ fileSaving: false });
      get().showToast("err", err instanceof Error ? err.message : "Save failed");
    }
  },

  createNewFile: async (rawPath) => {
    const projectId = get().activeProjectId;
    const cleaned = rawPath.trim().replace(/^\/+/, "");
    if (!projectId || !cleaned) return;
    try {
      await saveFile(projectId, cleaned, "");
      await get().refreshFiles(projectId);
      await get().openFile(cleaned, true);
      get().showToast("ok", `Created ${cleaned}`);
    } catch (err) {
      get().showToast("err", err instanceof Error ? err.message : "Failed to create file");
    }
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
    void setStoredActiveSessionId(projectId, sessionId);
    set({
      activeSessionId: sessionId,
      events: [],
      eventIdSet: {},
      lastEventId: 0,
      wsState: "reconnecting",
      sessionBusy: true,
    });

    try {
      // Hydrate persisted SQLite history across pages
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

      const merged = mergeEventsDedup([], {}, allEvents);
      const sessionMeta = get().sessions.find((s) => s.id === sessionId);
      set({
        events: merged.events,
        eventIdSet: merged.eventIdSet,
        lastEventId: merged.maxId,
        sessionStatus: sessionMeta?.status ?? "idle",
        sessionBusy: false,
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
      ? `Context from \`${chip.filePath}:${chip.startLine}-${chip.endLine}\`:\n\`\`\`\n${chip.snippet}\n\`\`\`\n\n${rawText || "Please inspect this code snippet."}`
      : rawText;

    wsInstance.send(JSON.stringify({ type: "prompt", text: composed }));
    set({ composerText: "", codeContext: null });
  },

  sendPermissionResponse: (requestId, optionId) => {
    if (!wsInstance || wsInstance.readyState !== WebSocket.OPEN) {
      get().showToast("err", "Connection lost. Reconnecting before approving...");
      return;
    }
    wsInstance.send(
      JSON.stringify({
        type: "permission_response",
        requestId,
        optionId,
      })
    );
  },

  cancelTurn: () => {
    if (!wsInstance || wsInstance.readyState !== WebSocket.OPEN) return;
    wsInstance.send(JSON.stringify({ type: "cancel" }));
  },

  disconnectWs: () => {
    closeActiveWs();
    set({ wsState: "offline" });
  },
}));
