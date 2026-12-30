import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Download,
  Folder,
  FolderPlus,
  Gauge,
  GitBranch,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { getProjectArchiveUrl, parseQuotaFromUsage } from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";

export function TopBar() {
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const selectProject = useIdeStore((s) => s.selectProject);
  const setProjectModalOpen = useIdeStore((s) => s.setProjectModalOpen);
  const setDeleteProjectTarget = useIdeStore((s) => s.setDeleteProjectTarget);
  const wsState = useIdeStore((s) => s.wsState);
  const gitStatus = useIdeStore((s) => s.gitStatus);
  const setGitSheetOpen = useIdeStore((s) => s.setGitSheetOpen);
  const processes = useIdeStore((s) => s.processes);
  const setProcessSheetOpen = useIdeStore((s) => s.setProcessSheetOpen);
  const setConfigSheetOpen = useIdeStore((s) => s.setConfigSheetOpen);
  const setAuthModalOpen = useIdeStore((s) => s.setAuthModalOpen);
  const authenticated = useIdeStore((s) => s.authenticated);
  const usage = useIdeStore((s) => s.usage);
  const usageLoading = useIdeStore((s) => s.usageLoading);
  const refreshUsage = useIdeStore((s) => s.refreshUsage);

  const [menuOpen, setMenuOpen] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const quota = parseQuotaFromUsage(usage);
  const runningProcs = processes.filter((p) => p.status === "running");
  const totalDevRamMiB = Math.round(
    runningProcs.reduce((sum, p) => sum + (p.rssMiB || 0), 0)
  );

  useEffect(() => {
    if (!menuOpen && !quotaOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setMenuOpen(false);
        setQuotaOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen, quotaOpen]);

  const wsBadge =
    wsState === "connected"
      ? { label: "Connected", dot: "bg-ok", text: "text-ok", ring: "border-ok/30 bg-ok/10" }
      : wsState === "ready"
        ? {
            label: "Ready",
            dot: "bg-teal-400",
            text: "text-teal-300",
            ring: "border-teal-400/30 bg-teal-400/10",
          }
        : wsState === "reconnecting"
          ? {
              label: "Reconnecting",
              dot: "bg-warn animate-pulse",
              text: "text-warn",
              ring: "border-warn/30 bg-warn/10",
            }
          : {
              label: "Offline",
              dot: "bg-err",
              text: "text-err",
              ring: "border-err/30 bg-err/10",
            };

  return (
    <header className="pt-safe shrink-0 bg-surface border-b border-line z-30">
      <div className="h-12 px-2 flex items-center justify-between gap-1.5 w-full overflow-hidden">
        {/* Project Folder selector */}
        <div className="flex-1 min-w-[76px] max-w-[136px]">
          <button
            type="button"
            onClick={() => {
              setMenuOpen(true);
              setQuotaOpen(false);
            }}
            data-testid="project-selector"
            className="w-full h-10 px-2 rounded-xl bg-elevated border border-line hover:border-line-strong flex items-center justify-between gap-1 text-left transition-colors"
            aria-label="Select project folder"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
          >
            <span className="flex items-center gap-1.5 min-w-0 flex-1">
              <Folder className="w-3.5 h-3.5 text-accent shrink-0" />
              <span className="text-[11.5px] font-medium text-ink truncate">
                {activeProject ? activeProject.name : "Folders"}
              </span>
            </span>
            <ChevronDown className="w-3 h-3 text-ink-muted shrink-0" />
          </button>
        </div>

        {menuOpen &&
          createPortal(
            <div
              className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
              role="dialog"
              aria-modal="true"
              aria-label="Project folders"
              data-testid="project-folder-sheet"
              onClick={() => setMenuOpen(false)}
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
                    <Folder className="w-4 h-4 text-accent shrink-0" />
                    <h2 className="text-[15px] font-semibold text-[#eef2f8] truncate">
                      Project Folders
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMenuOpen(false)}
                    className="h-9 w-9 rounded-lg flex items-center justify-center text-[#98a8c0] hover:text-[#eef2f8] hover:bg-[#182233] shrink-0"
                    aria-label="Close project folders"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-3 overflow-y-auto flex-1 min-h-0 space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setProjectModalOpen(true);
                    }}
                    data-testid="new-project-trigger"
                    className="w-full min-h-[46px] px-3.5 rounded-xl bg-accent-dim hover:bg-accent text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 transition-colors mb-2"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    New Project Folder
                  </button>

                  {projects.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setProjectModalOpen(true);
                      }}
                      className="w-full min-h-[52px] px-3.5 rounded-xl bg-[#121926] border border-dashed border-[#2a3952] text-[13px] text-[#98a8c0] hover:text-[#eef2f8] flex items-center justify-center gap-2"
                    >
                      <FolderPlus className="w-4 h-4 text-accent shrink-0" />
                      Create your first project folder
                    </button>
                  ) : (
                    projects.map((p) => {
                      const selected = p.id === activeProjectId;
                      const hint =
                        selected && gitStatus?.initialized
                          ? `${gitStatus.branch || "HEAD"} · ${p.path}`
                          : p.path;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          data-testid={`project-folder-row-${p.name}`}
                          onClick={() => {
                            setMenuOpen(false);
                            void selectProject(p.id);
                          }}
                          className={`w-full min-h-[52px] px-3 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2.5 transition-colors ${
                            selected
                              ? "bg-[#121926] border-accent/45 text-[#eef2f8]"
                              : "bg-[#0f1623] border-[#1d283b] hover:bg-[#162032] text-[#d6e0f0]"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <Folder
                              className={`w-4 h-4 shrink-0 ${
                                selected ? "text-accent" : "text-[#6c7d97]"
                              }`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-[13.5px] font-medium truncate">
                                {p.name}
                              </div>
                              <div className="text-[11px] font-mono text-[#6c7d97] truncate">
                                {hint}
                              </div>
                            </div>
                          </div>
                          {selected && (
                            <Check className="w-4 h-4 text-accent shrink-0" />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                {activeProject && (
                  <div className="px-3 py-3 border-t border-[#1d283b] bg-[#0d131f] flex items-center gap-2 shrink-0">
                    <a
                      href={getProjectArchiveUrl(activeProject.name)}
                      download={`${activeProject.name}.tar.gz`}
                      onClick={() => setMenuOpen(false)}
                      data-testid="project-archive-btn"
                      className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#121926] border border-[#2a3952] hover:border-accent/50 text-[12.5px] font-medium text-accent flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      Download Archive
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setDeleteProjectTarget(activeProject);
                      }}
                      data-testid="project-delete-btn"
                      className="min-h-[42px] px-3.5 rounded-xl bg-err/10 border border-err/35 hover:bg-err/20 text-[12.5px] font-medium text-err flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>,
            document.body
          )}

        {/* Right compact status pills */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Git badge/button */}
          {activeProject && (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setQuotaOpen(false);
                setGitSheetOpen(true);
              }}
              data-testid="git-badge-btn"
              className="h-7 px-1.5 rounded-full bg-elevated border border-line hover:border-line-strong flex items-center gap-1 text-[10px] font-medium text-ink transition-colors whitespace-nowrap"
              title={`Git: ${gitStatus?.initialized ? gitStatus.branch || "HEAD" : "Not initialized"}`}
              aria-label="Open Git control sheet"
            >
              <GitBranch className="w-3 h-3 text-accent shrink-0" />
              <span className="hidden min-[440px]:inline truncate font-mono max-w-[46px]">
                {gitStatus?.initialized ? gitStatus.branch || "HEAD" : "Git"}
              </span>
              {gitStatus && gitStatus.dirtyCount > 0 && (
                <span
                  data-testid="git-dirty-count"
                  className="min-w-[14px] h-[14px] px-0.5 rounded-full bg-warn/20 text-warn text-[9px] font-bold flex items-center justify-center tabular-nums leading-none shrink-0"
                >
                  {gitStatus.dirtyCount}
                </span>
              )}
            </button>
          )}

          {/* Dev Servers / Processes pill */}
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setQuotaOpen(false);
              setProcessSheetOpen(true);
            }}
            data-testid="processes-pill"
            className={`h-7 rounded-full border flex items-center justify-center gap-1 text-[10px] font-medium transition-colors whitespace-nowrap ${
              runningProcs.length > 0
                ? "px-1.5 bg-ok/10 border-ok/35 text-ok"
                : "w-7 bg-elevated border-line text-ink-muted hover:text-ink hover:border-line-strong"
            }`}
            title={
              runningProcs.length > 0
                ? `${runningProcs.length} running · ${totalDevRamMiB} MB dev RAM`
                : "Dev servers & processes"
            }
            aria-label="Open dev servers and process manager"
          >
            {runningProcs.length > 0 ? (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-ok shrink-0 animate-pulse" />
                <span data-testid="processes-running-count" className="tabular-nums font-semibold">
                  {runningProcs.length}
                </span>
                <span className="text-ink-dim leading-none">·</span>
                <span className="tabular-nums text-[9.5px] text-ink-muted">
                  {totalDevRamMiB}M
                </span>
              </>
            ) : (
              <Server className="w-3.5 h-3.5 shrink-0" />
            )}
          </button>

          {/* Config gear button */}
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setQuotaOpen(false);
              setConfigSheetOpen(true);
            }}
            data-testid="config-btn"
            className="h-7 w-7 rounded-full bg-elevated border border-line hover:border-line-strong flex items-center justify-center text-ink-muted hover:text-ink transition-colors shrink-0"
            title="Config (.env, Rules, MCP)"
            aria-label="Open configuration sheet"
          >
            <Settings className="w-3.5 h-3.5 shrink-0" />
          </button>

          {/* Quota pill */}
          <button
            type="button"
            onClick={() => {
              setQuotaOpen(true);
              setMenuOpen(false);
            }}
            data-testid="quota-pill"
            aria-haspopup="dialog"
            aria-expanded={quotaOpen}
            className={`h-7 px-1.5 rounded-full bg-elevated border flex items-center gap-0.5 text-[10px] font-medium text-ink-muted hover:text-ink transition-colors whitespace-nowrap ${
              usage?.stale ? "border-warn/40" : "border-line"
            }`}
            title={
              usage?.stale
                ? "Remaining quota (5h / weekly) — stale cached snapshot"
                : "Remaining quota (5h / weekly)"
            }
          >
            <Gauge className={`w-3 h-3 shrink-0 mr-0.5 ${usage?.stale ? "text-warn" : "text-accent"}`} />
            <span className="tabular-nums text-ink">
              {quota.fiveHourPct !== null ? `${quota.fiveHourPct}` : "—"}
            </span>
            <span className="text-ink-dim">/</span>
            <span className="tabular-nums">
              {quota.weeklyPct !== null ? `${quota.weeklyPct}` : "—"}
            </span>
          </button>

          {quotaOpen &&
            createPortal(
              <div
                className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
                role="dialog"
                aria-modal="true"
                aria-label="Gemini quota"
                data-testid="quota-bottom-sheet"
                onClick={() => setQuotaOpen(false)}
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
                      <Gauge className={`w-4 h-4 shrink-0 ${usage?.stale ? "text-warn" : "text-accent"}`} />
                      <h2 className="text-[15px] font-semibold text-[#eef2f8] truncate">
                        Gemini Quota
                      </h2>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void refreshUsage()}
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-[#98a8c0] hover:text-[#eef2f8] hover:bg-[#182233]"
                        aria-label="Refresh quota"
                      >
                        <RefreshCw className={`w-4 h-4 ${usageLoading ? "animate-spin" : ""}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuotaOpen(false)}
                        className="h-9 w-9 rounded-lg flex items-center justify-center text-[#98a8c0] hover:text-[#eef2f8] hover:bg-[#182233]"
                        aria-label="Close quota sheet"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="p-4 space-y-3 overflow-y-auto flex-1 min-h-0">
                    <div className="rounded-xl bg-[#121926] border border-[#233046] p-3.5 space-y-3 text-[12.5px]">
                      <QuotaRow label="5-hour remaining" pct={quota.fiveHourPct} />
                      <QuotaRow label="Weekly remaining" pct={quota.weeklyPct} />
                    </div>

                    {usage?.stale ? (
                      <p className="text-[11.5px] text-warn m-0">
                        Showing cached snapshot (refresh timed out or failed).
                      </p>
                    ) : (
                      usage?.cached && (
                        <p className="text-[11.5px] text-[#6c7d97] m-0">
                          Cached from bridge (60s TTL)
                        </p>
                      )
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setQuotaOpen(false);
                        setAuthModalOpen(true);
                      }}
                      data-testid="quota-signin-btn"
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#121926] border border-[#2a3952] hover:border-accent/50 text-[13px] font-medium text-[#eef2f8] flex items-center justify-center gap-2 transition-colors"
                    >
                      <KeyRound className="w-4 h-4 text-accent shrink-0" />
                      <span>
                        {authenticated === false
                          ? "Sign in to Antigravity"
                          : "Account Sign-In"}
                      </span>
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

          {/* WebSocket status pill */}
          <span
            data-testid="ws-status-pill"
            className={`h-7 px-1.5 rounded-full border flex items-center gap-1 text-[10px] font-medium whitespace-nowrap ${wsBadge.ring} ${wsBadge.text}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${wsBadge.dot}`} />
            {wsBadge.label}
          </span>
        </div>
      </div>
    </header>
  );
}

function QuotaRow({ label, pct }: { label: string; pct: number | null }) {
  const barColor =
    pct === null
      ? "bg-line-strong"
      : pct > 40
        ? "bg-ok"
        : pct > 15
          ? "bg-warn"
          : "bg-err";
  return (
    <div>
      <div className="flex items-center justify-between text-ink-muted mb-1">
        <span>{label}</span>
        <span className="text-ink font-medium tabular-nums">
          {pct !== null ? `${pct}%` : "N/A"}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-canvas overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }}
        />
      </div>
    </div>
  );
}
