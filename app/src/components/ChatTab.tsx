import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Cpu,
  FileText,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  classifyPermissionActions,
  deriveChatTitle,
  deriveSessionView,
  isGenericChatTitle,
  mergePendingPermissions,
  type PermissionActionButton,
  type ToolCallItem,
} from "../lib/events.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type {
  ActiveModelInfo,
  CheckpointRecord,
  ExecutionMode,
  PermissionRequestPayload,
} from "../types.ts";
import { RewindSheet } from "./RewindSheet.tsx";
import { SimpleMarkdown } from "./SimpleMarkdown.tsx";

export function ModelEffortPill({
  model,
  onClick,
}: {
  model: ActiveModelInfo | null | undefined;
  onClick: () => void;
}) {
  const familyLabel = model?.family?.trim() || model?.label?.trim() || "Default model";
  const effort = model?.effort?.trim() || null;

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="chat-model-pill"
      aria-label={`Active model ${familyLabel}${effort ? `, ${effort} effort` : ""}. Tap to change.`}
      className="h-6 max-w-full px-2 rounded-full bg-canvas border border-line hover:border-accent/45 text-[11px] text-ink-muted hover:text-ink inline-flex items-center gap-1.5 min-w-0 transition-colors"
    >
      <Cpu className="w-3 h-3 text-accent shrink-0" />
      <span className="truncate font-medium text-ink/90">{familyLabel}</span>
      {effort && (
        <>
          <span className="text-ink-dim shrink-0">·</span>
          <span className="text-accent font-medium shrink-0">{effort}</span>
        </>
      )}
      <ChevronDown className="w-3 h-3 text-ink-dim shrink-0" />
    </button>
  );
}

export function ExecutionModePill({
  mode,
  onClick,
}: {
  mode: ExecutionMode;
  onClick: () => void;
}) {
  const label =
    mode === "auto" ? "Auto" : mode === "always-proceed" ? "Proceed" : "Review";
  const Icon =
    mode === "auto" ? Zap : mode === "always-proceed" ? ShieldAlert : ShieldCheck;
  const toneClass =
    mode === "auto"
      ? "border-ok/35 bg-ok/10 text-ok"
      : mode === "always-proceed"
        ? "border-warn/40 bg-warn/10 text-warn"
        : "border-line bg-canvas text-ink-muted hover:text-ink";

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="chat-mode-pill"
      aria-label={`Command execution mode: ${label}. Tap to change.`}
      className={`h-6 px-2 rounded-full border text-[10.5px] font-medium inline-flex items-center gap-1 shrink-0 transition-colors ${toneClass}`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span>{label}</span>
    </button>
  );
}

export function formatSessionTitle(title: string | null | undefined): string {
  const trimmed = title?.trim();
  if (!trimmed || /^session\s+[0-9a-f]{4,}$/i.test(trimmed)) {
    return "New Chat";
  }
  return trimmed;
}

function formatThreadTime(updatedAt: number): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
  const deltaSec = Math.max(0, Math.floor((Date.now() - updatedAt) / 1000));
  if (deltaSec < 60) return "Just now";
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m ago`;
  const deltaHr = Math.floor(deltaMin / 60);
  if (deltaHr < 24) return `${deltaHr}h ago`;
  return new Date(updatedAt).toLocaleDateString([], { month: "short", day: "numeric" });
}

function optionStyle(kind: string): string {
  if (kind === "allow_once" || kind === "allow_always") {
    return "bg-ok text-[#062116] font-semibold hover:brightness-110";
  }
  if (kind === "reject_once" || kind === "reject_always") {
    return "bg-err/15 text-err border border-err/40 font-medium hover:bg-err/25";
  }
  return "bg-elevated text-ink border border-line-strong font-medium hover:bg-hover";
}

function formatPermissionInput(req: PermissionRequestPayload): string {
  if (typeof req.command === "string" && req.command.trim()) {
    return req.command.trim();
  }
  const toolCall = req.toolCall;
  if (!toolCall) return "Agent requested permission to proceed.";
  const raw = toolCall.rawInput;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const cmd =
      (typeof raw.CommandLine === "string" && raw.CommandLine.trim()) ||
      (typeof raw.command === "string" && raw.command.trim()) ||
      (typeof raw.Command === "string" && raw.Command.trim()) ||
      (typeof raw.cmd === "string" && raw.cmd.trim());
    if (cmd) return cmd;
  }
  if (toolCall.title) return toolCall.title;
  if (raw) {
    try {
      return JSON.stringify(raw, null, 2);
    } catch {
      return "Tool call";
    }
  }
  return toolCall.name || "Tool call";
}

export function ChatTab() {
  const events = useIdeStore((s) => s.events);
  const projects = useIdeStore((s) => s.projects);
  const sessions = useIdeStore((s) => s.sessions);
  const activeSessionId = useIdeStore((s) => s.activeSessionId);
  const sessionStatus = useIdeStore((s) => s.sessionStatus);
  const sessionBusy = useIdeStore((s) => s.sessionBusy);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const composerText = useIdeStore((s) => s.composerText);
  const setComposerText = useIdeStore((s) => s.setComposerText);
  const codeContext = useIdeStore((s) => s.codeContext);
  const setCodeContext = useIdeStore((s) => s.setCodeContext);
  const selectSession = useIdeStore((s) => s.selectSession);
  const startNewSession = useIdeStore((s) => s.startNewSession);
  const sendPrompt = useIdeStore((s) => s.sendPrompt);
  const sendPermissionResponse = useIdeStore((s) => s.sendPermissionResponse);
  const cancelTurn = useIdeStore((s) => s.cancelTurn);
  const serverPendingPermissions = useIdeStore((s) => s.serverPendingPermissions);
  const serverPendingAuthoritative = useIdeStore((s) => s.serverPendingAuthoritative);
  const permissionSyncInFlight = useIdeStore((s) => s.permissionSyncInFlight);
  const permissionSyncError = useIdeStore((s) => s.permissionSyncError);
  const syncSessionState = useIdeStore((s) => s.syncSessionState);
  const setProjectModalOpen = useIdeStore((s) => s.setProjectModalOpen);
  const setArtifactsOpen = useIdeStore((s) => s.setArtifactsOpen);
  const setConfigSheetOpen = useIdeStore((s) => s.setConfigSheetOpen);
  const activeModel = useIdeStore((s) => s.activeModel);
  const executionMode = useIdeStore((s) => s.executionMode);
  const openFile = useIdeStore((s) => s.openFile);
  const openPreviewForPort = useIdeStore((s) => s.openPreviewForPort);
  const rewindSession = useIdeStore((s) => s.rewindSession);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const feedRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [sending, setSending] = useState(false);
  const [rewindTarget, setRewindTarget] = useState<CheckpointRecord | null>(null);
  const [chatsSheetOpen, setChatsSheetOpen] = useState(false);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  useEffect(() => {
    if (!chatsSheetOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setChatsSheetOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chatsSheetOpen]);

  const view = useMemo(() => deriveSessionView(events), [events]);
  const activeSessionDisplayTitle = useMemo(() => {
    if (!isGenericChatTitle(activeSession?.title)) {
      return formatSessionTitle(activeSession?.title);
    }
    const firstUser = view.items.find((item) => item.kind === "user");
    if (firstUser && firstUser.kind === "user") {
      const derived = deriveChatTitle(firstUser.text);
      if (derived) return derived;
    }
    return "New Chat";
  }, [activeSession?.title, view.items]);
  // When bridge snapshot is authoritative (replay_complete / GET /api/sessions/:id),
  // never filter live server pendingPermissions against historical resolvedIds from prior restarts.
  const pendingPermissions = useMemo(
    () =>
      serverPendingAuthoritative
        ? serverPendingPermissions
        : mergePendingPermissions(
            view.pendingPermissions,
            serverPendingPermissions,
            view.resolvedPermissionIds
          ),
    [
      serverPendingAuthoritative,
      view.pendingPermissions,
      serverPendingPermissions,
      view.resolvedPermissionIds,
    ]
  );
  const isApprovalMismatch =
    sessionStatus === "awaiting_approval" && pendingPermissions.length === 0;
  const isRunning =
    sessionStatus === "running" ||
    sessionStatus === "awaiting_approval" ||
    pendingPermissions.length > 0;

  // Auto-heal any state mismatch where sessionStatus says awaiting_approval with no visible card
  const autoSyncAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isApprovalMismatch || !activeSessionId) {
      autoSyncAttemptedRef.current = null;
      return;
    }
    if (autoSyncAttemptedRef.current !== activeSessionId) {
      autoSyncAttemptedRef.current = activeSessionId;
      void syncSessionState(activeSessionId);
    }
  }, [isApprovalMismatch, activeSessionId, syncSessionState]);

  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [view.items.length, pendingPermissions.length]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
  }, [composerText]);

  const handleSend = async () => {
    if (sending || isRunning || (!composerText.trim() && !codeContext)) return;
    setSending(true);
    try {
      await sendPrompt();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-full w-full min-h-0 overflow-hidden">
      {/* Compact Chat Thread Switcher Strip */}
      <div className="shrink-0 min-h-[48px] px-2.5 py-1 bg-surface/60 border-b border-line flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {sessions.length > 0 ? (
            <button
              type="button"
              onClick={() => setChatsSheetOpen(true)}
              data-testid="chat-thread-switcher"
              aria-label="Switch chat thread"
              aria-haspopup="dialog"
              aria-expanded={chatsSheetOpen}
              className="h-10 max-w-full px-2.5 rounded-full bg-[#121926] border border-[#2a3952] hover:border-accent/50 flex items-center gap-1.5 text-left transition-colors min-w-0"
            >
              <MessageSquare className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="text-[12px] font-medium text-[#eef2f8] truncate">
                {activeSessionDisplayTitle}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[#6c7d97] shrink-0" />
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted truncate px-1">
              <MessageSquare className="w-3.5 h-3.5 text-ink-dim shrink-0" />
              <span className="truncate">
                {activeProjectId ? "New Chat" : "Select a folder"}
              </span>
            </span>
          )}
          {sessionStatus === "running" && pendingPermissions.length === 0 && (
            <span className="text-[10.5px] text-accent font-medium shrink-0 animate-pulse">
              Working…
            </span>
          )}
          {(pendingPermissions.length > 0 || sessionStatus === "awaiting_approval") && (
            <span className="text-[10.5px] text-warn font-medium shrink-0">
              {pendingPermissions.length > 0 ? "Approval needed" : "Syncing approval…"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={!activeProjectId}
            onClick={() => setArtifactsOpen(true)}
            data-testid="open-artifacts-btn"
            className="h-10 px-2.5 rounded-xl bg-elevated border border-line hover:border-line-strong text-[11.5px] font-medium text-ink-muted hover:text-ink flex items-center gap-1 shrink-0 disabled:opacity-40"
            title="Artifacts & Docs"
          >
            <FileText className="w-3.5 h-3.5 text-accent shrink-0" />
            <span className="hidden min-[400px]:inline">Artifacts</span>
          </button>

          <button
            type="button"
            disabled={!activeProjectId || sessionBusy}
            onClick={() => void startNewSession()}
            data-testid="new-session-btn"
            className="h-10 px-2.5 rounded-xl bg-elevated border border-line hover:border-accent/50 text-[11.5px] font-medium text-ink flex items-center gap-1.5 shrink-0 whitespace-nowrap disabled:opacity-40"
          >
            <MessageSquarePlus className="w-3.5 h-3.5 text-accent shrink-0" />
            New Chat
          </button>
        </div>
      </div>

      {chatsSheetOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
            role="dialog"
            aria-modal="true"
            aria-label={`Chats in ${activeProject?.name || "project"}`}
            data-testid="chat-threads-sheet"
            onClick={() => setChatsSheetOpen(false)}
          >
            <div
              className="w-full max-w-md rounded-t-2xl sm:rounded-2xl bg-[#0b101b] border border-[#233046] shadow-2xl overflow-hidden max-h-[78dvh] flex flex-col pb-safe"
              onClick={(ev) => ev.stopPropagation()}
            >
              <div className="flex justify-center pt-2.5 pb-1 shrink-0 sm:hidden">
                <span className="w-9 h-1 rounded-full bg-[#2a3952]" />
              </div>

              <div className="px-4 py-3 border-b border-[#1d283b] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <MessageSquare className="w-4 h-4 text-accent shrink-0" />
                  <h2 className="text-[15px] font-semibold text-[#eef2f8] truncate">
                    Chats in {activeProject?.name || "Project"}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setChatsSheetOpen(false)}
                  className="h-9 w-9 rounded-lg flex items-center justify-center text-[#98a8c0] hover:text-[#eef2f8] hover:bg-[#182233] shrink-0"
                  aria-label="Close chats sheet"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 overflow-y-auto flex-1 min-h-0 space-y-1.5">
                <button
                  type="button"
                  disabled={!activeProjectId || sessionBusy}
                  onClick={() => {
                    setChatsSheetOpen(false);
                    void startNewSession();
                  }}
                  data-testid="sheet-new-chat-btn"
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-accent-dim hover:bg-accent text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 transition-colors mb-2 disabled:opacity-40"
                >
                  <MessageSquarePlus className="w-4 h-4 shrink-0" />
                  New Chat
                </button>

                {sessions.map((s) => {
                  const selected = s.id === activeSessionId;
                  const title = formatSessionTitle(s.title);
                  const when = formatThreadTime(s.updated_at);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      data-testid={`chat-thread-row-${s.id}`}
                      onClick={() => {
                        setChatsSheetOpen(false);
                        void selectSession(s.id);
                      }}
                      className={`w-full min-h-[52px] px-3 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2.5 transition-colors ${
                        selected
                          ? "bg-[#121926] border-accent/45 text-[#eef2f8]"
                          : "bg-[#0f1623] border-[#1d283b] hover:bg-[#162032] text-[#d6e0f0]"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <MessageSquare
                          className={`w-4 h-4 shrink-0 ${
                            selected ? "text-accent" : "text-[#6c7d97]"
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[13.5px] font-medium truncate">
                            {title}
                          </div>
                          <div className="text-[11px] text-[#6c7d97] flex items-center gap-1.5">
                            {when && <span>{when}</span>}
                            {s.status === "awaiting_approval" && (
                              <span className="text-warn font-medium">· Approval needed</span>
                            )}
                            {s.status === "running" && (
                              <span className="text-accent font-medium">· Working</span>
                            )}
                          </div>
                        </div>
                      </div>
                      {selected && <Check className="w-4 h-4 text-accent shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Scrollable Message & Event Feed */}
      <div
        ref={feedRef}
        className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3"
      >
        {!activeProjectId ? (
          <EmptyState
            title="No project open"
            desc="Create a project folder on your Devbox to start coding with Antigravity."
            actionLabel="New Project"
            onAction={() => setProjectModalOpen(true)}
          />
        ) : view.items.length === 0 && pendingPermissions.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
            <div className="w-11 h-11 rounded-2xl bg-elevated border border-line flex items-center justify-center mb-3">
              <Sparkles className="w-5 h-5 text-accent" />
            </div>
            <h3 className="text-[14.5px] font-semibold text-ink mb-1">
              Antigravity Mobile
            </h3>
            <p className="text-[12.5px] text-ink-muted leading-relaxed max-w-[260px]">
              Send a prompt to edit files, run commands, or review diffs right from your phone.
            </p>
          </div>
        ) : (
          view.items.map((item) => {
            switch (item.kind) {
              case "user":
                return (
                  <div key={item.id} className="flex justify-end">
                    <div className="max-w-[88%] rounded-2xl rounded-br-sm bg-accent-dim text-white px-3.5 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words">
                      {item.text}
                    </div>
                  </div>
                );

              case "thought":
                return <ThinkingBlock key={item.id} text={item.text} />;

              case "assistant":
                return (
                  <div key={item.id} className="w-full pr-2">
                    <SimpleMarkdown
                      text={item.text}
                      projectName={activeProject?.name ?? null}
                      projectPath={activeProject?.path ?? null}
                      onOpenFile={(relPath) => void openFile(relPath, true)}
                      onPreviewPort={openPreviewForPort}
                    />
                  </div>
                );

              case "tool":
                return <ToolCallCard key={item.id} tool={item.tool} />;

              case "permission_resolved": {
                const isAuto = Boolean(item.payload.autoApproved || item.payload.reason === "auto_approved");
                const summaryText =
                  item.payload.command?.trim() ||
                  item.payload.title?.trim() ||
                  (item.payload.outcome.outcome === "selected"
                    ? item.payload.outcome.optionId
                    : "cancelled");
                return (
                  <div
                    key={item.id}
                    data-testid={isAuto ? "permission-auto-approved-badge" : "permission-resolved-row"}
                    className={`flex items-center gap-2 text-[11.5px] px-2.5 py-1.5 rounded-lg border ${
                      isAuto
                        ? "bg-ok/10 border-ok/30 text-ink"
                        : "bg-surface border-line text-ink-muted"
                    }`}
                  >
                    {isAuto ? (
                      <Zap className="w-3.5 h-3.5 text-ok shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-ok shrink-0" />
                    )}
                    {isAuto && (
                      <span className="px-1.5 py-0.5 rounded bg-ok/20 text-ok text-[9.5px] font-semibold uppercase tracking-wide shrink-0">
                        Auto-approved
                      </span>
                    )}
                    <span className="truncate font-mono text-[11px] flex-1" title={item.payload.safetyReason || summaryText}>
                      {summaryText}
                    </span>
                  </div>
                );
              }

              case "turn_complete":
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-2 text-[11px] text-ink-dim pt-1"
                  >
                    <span className="h-px flex-1 bg-line" />
                    <span className="whitespace-nowrap">
                      Done
                      {typeof item.durationMs === "number"
                        ? ` · ${(item.durationMs / 1000).toFixed(1)}s`
                        : ""}
                    </span>
                    {item.checkpoint && !isRunning && (
                      <button
                        type="button"
                        data-testid="rewind-turn-btn"
                        data-checkpoint-id={item.checkpoint.checkpointId}
                        onClick={() => setRewindTarget(item.checkpoint!)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-elevated border border-line hover:border-warn/50 text-[10.5px] font-medium text-ink-muted hover:text-warn transition-colors whitespace-nowrap shrink-0"
                        title="Rewind workspace to before this turn"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Rewind
                      </button>
                    )}
                    <span className="h-px flex-1 bg-line" />
                  </div>
                );

              case "rewound": {
                const count =
                  item.payload.modifiedFiles.length +
                  item.payload.restoredFiles.length +
                  item.payload.deletedFiles.length;
                return (
                  <div
                    key={item.id}
                    data-testid="session-rewound-chip"
                    className="flex items-center gap-2 text-[11.5px] text-warn px-2.5 py-1.5 rounded-lg bg-warn/10 border border-warn/30"
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      Rewound {count} file{count === 1 ? "" : "s"} to checkpoint{" "}
                      <code className="font-mono">{item.payload.commitHash.slice(0, 7)}</code>
                    </span>
                  </div>
                );
              }

              case "error":
                return (
                  <div
                    key={item.id}
                    className="rounded-xl bg-err/10 border border-err/30 px-3 py-2.5 flex items-start gap-2 text-[12.5px] text-err"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="break-words">{item.message}</span>
                  </div>
                );
            }
          })
        )}
      </div>

      {/* Sticky Permission Approval Bar pinned directly above Chat input bar */}
      {pendingPermissions.length > 0 && (
        <div
          className="shrink-0 max-h-[42dvh] overflow-y-auto px-3 py-2 bg-surface border-t border-warn/50 space-y-2 z-20"
          data-testid="permission-card-dock"
        >
          {pendingPermissions.map((req) => (
            <PermissionApprovalCard
              key={req.requestId}
              req={req}
              onRespond={(optionId) => sendPermissionResponse(req.requestId, optionId)}
            />
          ))}
        </div>
      )}

      {/* Fallback Recovery Bar: never leave "Approval needed" without tappable controls */}
      {isApprovalMismatch && (
        <PermissionResyncBar
          syncing={permissionSyncInFlight}
          error={permissionSyncError}
          onResync={() => void syncSessionState(undefined, { manual: true })}
          onCancel={cancelTurn}
        />
      )}

      {/* Bottom Composer */}
      <div className="shrink-0 px-2.5 py-2 bg-surface border-t border-line">
        <div className="mb-1.5 flex items-center justify-between gap-2 min-w-0">
          <ModelEffortPill
            model={activeModel}
            onClick={() => setConfigSheetOpen(true, "model")}
          />
          <ExecutionModePill
            mode={executionMode}
            onClick={() => setConfigSheetOpen(true, "model")}
          />
        </div>

        {codeContext && (
          <div
            data-testid="composer-context-chip"
            className={`mb-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border ${
              codeContext.kind === "process_error" || codeContext.kind === "browser_error"
                ? "bg-err/10 border-err/35"
                : "bg-accent/10 border-accent/30"
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {codeContext.kind === "process_error" ? (
                <Terminal className="w-3.5 h-3.5 text-err shrink-0" />
              ) : codeContext.kind === "browser_error" ? (
                <AlertTriangle className="w-3.5 h-3.5 text-err shrink-0" />
              ) : (
                <Code2 className="w-3.5 h-3.5 text-accent shrink-0" />
              )}
              <span
                className={`text-[11.5px] font-mono truncate ${
                  codeContext.kind === "process_error" || codeContext.kind === "browser_error"
                    ? "text-err"
                    : "text-accent"
                }`}
              >
                {codeContext.kind === "process_error" || codeContext.kind === "browser_error"
                  ? codeContext.title || codeContext.filePath
                  : `${codeContext.filePath}:${codeContext.startLine}-${codeContext.endLine}`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCodeContext(null)}
              className="p-0.5 rounded text-ink-muted hover:text-ink"
              aria-label="Remove attached context"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={composerText}
            onChange={(e) => setComposerText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            data-testid="chat-composer-input"
            placeholder={activeProjectId ? "Message Antigravity…" : "Create a project first…"}
            className="flex-1 min-h-[40px] max-h-[120px] resize-none rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-dim leading-snug"
          />

          {isRunning ? (
            <button
              type="button"
              onClick={cancelTurn}
              data-testid="cancel-turn-btn"
              className="h-10 w-10 rounded-xl bg-err/20 border border-err/40 text-err flex items-center justify-center shrink-0 hover:bg-err/30"
              aria-label="Cancel turn"
            >
              <Square className="w-4 h-4 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={sending || sessionBusy || (!composerText.trim() && !codeContext)}
              onClick={() => void handleSend()}
              data-testid="send-prompt-btn"
              className="h-10 w-10 rounded-xl bg-accent-dim text-white flex items-center justify-center shrink-0 disabled:opacity-40 hover:bg-accent"
              aria-label="Send prompt"
            >
              <Send className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      {rewindTarget && activeSessionId && (
        <RewindSheet
          sessionId={activeSessionId}
          checkpoint={rewindTarget}
          onClose={() => setRewindTarget(null)}
          onConfirm={rewindSession}
        />
      )}
    </div>
  );
}

function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl bg-surface border border-line overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center gap-1.5 text-left text-[11.5px] text-ink-muted hover:text-ink"
      >
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        )}
        <span className="font-medium text-warn/90">Thinking</span>
        {!open && (
          <span className="truncate text-ink-dim ml-1 flex-1">
            {text.replace(/\s+/g, " ").slice(0, 70)}
          </span>
        )}
      </button>
      {open && (
        <div className="px-3 pb-2.5 pt-0.5 text-[12px] leading-relaxed text-ink-muted whitespace-pre-wrap break-words border-t border-line/60">
          {text}
        </div>
      )}
    </div>
  );
}

function ToolCallCard({ tool }: { tool: ToolCallItem }) {
  const [open, setOpen] = useState(false);
  const statusColor =
    tool.status === "completed"
      ? "bg-ok"
      : tool.status === "failed" || tool.status === "error"
        ? "bg-err"
        : tool.status === "pending"
          ? "bg-warn"
          : "bg-accent animate-pulse";

  const outputText = tool.contentTexts.join("\n").trim();

  return (
    <div className="rounded-xl bg-elevated border border-line overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center gap-2 text-left"
      >
        {tool.kind === "execute" ? (
          <Terminal className="w-3.5 h-3.5 text-ink-muted shrink-0" />
        ) : (
          <Wrench className="w-3.5 h-3.5 text-ink-muted shrink-0" />
        )}
        <span className="text-[12px] font-mono text-ink truncate flex-1">{tool.title}</span>
        <span className={`w-2 h-2 rounded-full shrink-0 ${statusColor}`} title={tool.status} />
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-ink-dim shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-ink-dim shrink-0" />
        )}
      </button>

      {open && (
        <div className="px-3 pb-2.5 pt-1 border-t border-line space-y-2 text-[11.5px] font-mono min-w-0 overflow-hidden">
          {tool.rawInput !== undefined && (
            <pre className="w-full max-w-full p-2 rounded-lg bg-canvas text-ink-muted overflow-x-auto whitespace-pre-wrap break-words m-0 max-h-40">
              {typeof tool.rawInput === "string"
                ? tool.rawInput
                : JSON.stringify(tool.rawInput, null, 2)}
            </pre>
          )}
          {outputText && (
            <pre className="w-full max-w-full p-2 rounded-lg bg-canvas text-ink overflow-x-auto whitespace-pre-wrap break-words m-0 max-h-48">
              {outputText}
            </pre>
          )}
          {tool.diffs.length > 0 && (
            <div className="text-[11px] text-accent">
              {tool.diffs.length} file diff{tool.diffs.length === 1 ? "" : "s"} available in Diffs tab
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function PermissionResyncBar({
  syncing,
  error,
  onResync,
  onCancel,
}: {
  syncing: boolean;
  error?: string | null;
  onResync: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="shrink-0 px-3 py-2 bg-surface border-t border-warn/50 z-20"
      data-testid="permission-resync-dock"
    >
      <div className="rounded-xl bg-elevated border border-warn/50 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-warn shrink-0" />
            <span className="text-[12px] text-ink truncate">
              {syncing ? "Syncing approval…" : "Approval prompt pending sync"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={syncing}
              data-testid="perm-resync-btn"
              onClick={onResync}
              className="h-8 px-2.5 rounded-lg bg-accent/15 border border-accent/40 text-accent text-[11.5px] font-medium flex items-center gap-1 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Syncing…" : "Re-sync"}
            </button>
            <button
              type="button"
              data-testid="perm-fallback-cancel-btn"
              onClick={onCancel}
              className="h-8 px-2.5 rounded-lg bg-err/15 border border-err/40 text-err text-[11.5px] font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
        {error && (
          <p
            data-testid="perm-resync-error"
            className="text-[11px] text-err m-0 break-words"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export function PermissionApprovalCard({
  req,
  onRespond,
}: {
  req: PermissionRequestPayload;
  onRespond: (optionId: string) => boolean;
}) {
  const [clicked, setClicked] = useState<string | null>(null);
  const actions = useMemo(() => classifyPermissionActions(req.options), [req.options]);

  // Safety reset so a lost frame can never freeze the buttons disabled
  useEffect(() => {
    if (!clicked) return;
    const timer = window.setTimeout(() => setClicked(null), 4000);
    return () => window.clearTimeout(timer);
  }, [clicked]);

  const formattedCommand = formatPermissionInput(req);
  const rawTitle =
    req.title || req.toolCall?.title || req.toolCall?.name || req.toolCall?.kind || "tool";
  const title =
    rawTitle.trim() === formattedCommand.trim()
      ? req.toolCall?.name || req.toolCall?.kind || "Command"
      : rawTitle;

  return (
    <div
      data-testid="permission-card"
      data-request-id={req.requestId}
      className="rounded-xl bg-elevated border border-warn/50 p-2.5 space-y-2 shadow-lg"
    >
      <div className="flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-warn shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[12.5px] font-semibold text-ink">
              Approval required
            </span>
            {req.isDaemon && (
              <span
                data-testid="permission-daemon-badge"
                className="px-1.5 py-0.5 rounded bg-warn/20 border border-warn/40 text-warn text-[9.5px] font-mono font-bold uppercase leading-none"
              >
                Daemon
              </span>
            )}
          </div>
          <div className="text-[11px] text-ink-muted truncate">{title}</div>
        </div>
      </div>

      <pre className="p-2 rounded-lg bg-canvas border border-line text-[11px] font-mono text-ink overflow-x-auto max-h-20 m-0 whitespace-pre-wrap break-all">
        {formattedCommand}
      </pre>

      <div className="flex items-center gap-1.5 flex-wrap">
        {actions.map((opt: PermissionActionButton) => (
          <button
            key={opt.optionId}
            type="button"
            disabled={clicked !== null}
            data-testid={`perm-btn-${opt.optionId}`}
            data-option-kind={opt.kind}
            onClick={() => {
              setClicked(opt.optionId);
              const sent = onRespond(opt.optionId);
              if (!sent) {
                setClicked(null);
              }
            }}
            className={`flex-1 min-w-[82px] h-9 px-2.5 rounded-lg text-[12px] whitespace-nowrap transition-all disabled:opacity-50 ${optionStyle(opt.kind)}`}
          >
            {clicked === opt.optionId ? `${opt.label}…` : opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function EmptyState({
  title,
  desc,
  actionLabel,
  onAction,
}: {
  title: string;
  desc: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
      <h3 className="text-[14.5px] font-semibold text-ink mb-1">{title}</h3>
      <p className="text-[12.5px] text-ink-muted mb-4 max-w-[260px]">{desc}</p>
      <button
        type="button"
        onClick={onAction}
        className="h-9 px-4 rounded-xl bg-accent-dim text-white text-[12.5px] font-medium hover:bg-accent"
      >
        {actionLabel}
      </button>
    </div>
  );
}
