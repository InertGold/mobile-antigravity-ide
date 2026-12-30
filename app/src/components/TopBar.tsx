import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Download,
  FolderPlus,
  Gauge,
  GitBranch,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Trash2,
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
  const menuRef = useRef<HTMLDivElement | null>(null);
  const quotaRef = useRef<HTMLDivElement | null>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const quota = parseQuotaFromUsage(usage);
  const runningProcs = processes.filter((p) => p.status === "running");
  const totalDevRamMiB = Math.round(
    runningProcs.reduce((sum, p) => sum + (p.rssMiB || 0), 0)
  );

  useEffect(() => {
    const onOutside = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
      if (quotaRef.current && !quotaRef.current.contains(ev.target as Node)) {
        setQuotaOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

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
      <div className="h-12 px-1.5 flex items-center justify-between gap-1 w-full overflow-visible">
        {/* Project selector */}
        <div className="relative flex-1 min-w-[58px] max-w-[104px]" ref={menuRef}>
          <button
            type="button"
            onClick={() => {
              setMenuOpen((v) => !v);
              setQuotaOpen(false);
            }}
            data-testid="project-selector"
            className="w-full h-7 px-1.5 rounded-lg bg-elevated border border-line hover:border-line-strong flex items-center justify-between gap-0.5 text-left transition-colors"
            aria-label="Select project"
          >
            <span className="text-[11.5px] font-medium text-ink truncate">
              {activeProject ? activeProject.name : "No project"}
            </span>
            <ChevronDown className="w-3 h-3 text-ink-muted shrink-0" />
          </button>

          {menuOpen && (
            <div className="absolute left-0 top-9 w-64 rounded-xl bg-elevated border border-line-strong shadow-2xl overflow-hidden z-50">
              <div className="px-3 py-2 border-b border-line flex items-center justify-between">
                <span className="text-[11px] font-medium text-ink-muted">Projects</span>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setProjectModalOpen(true);
                  }}
                  data-testid="new-project-trigger"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-accent/15 text-accent text-[11px] font-medium hover:bg-accent/25"
                >
                  <Plus className="w-3 h-3" />
                  New
                </button>
              </div>
              <div className="max-h-56 overflow-y-auto py-1">
                {projects.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setProjectModalOpen(true);
                    }}
                    className="w-full px-3 py-2.5 text-left text-[12.5px] text-accent flex items-center gap-2 hover:bg-hover"
                  >
                    <FolderPlus className="w-4 h-4" />
                    Create your first project
                  </button>
                ) : (
                  projects.map((p) => {
                    const selected = p.id === activeProjectId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          void selectProject(p.id);
                        }}
                        className={`w-full px-3 py-2 text-left text-[12.5px] flex items-center justify-between gap-2 hover:bg-hover ${
                          selected ? "bg-accent/10 text-accent font-medium" : "text-ink"
                        }`}
                      >
                        <span className="truncate">{p.name}</span>
                        {selected && <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
              {activeProject && (
                <div className="px-2 py-2 border-t border-line bg-surface/80 flex items-center gap-1.5">
                  <a
                    href={getProjectArchiveUrl(activeProject.name)}
                    download={`${activeProject.name}.tar.gz`}
                    onClick={() => setMenuOpen(false)}
                    data-testid="project-archive-btn"
                    className="flex-1 h-7 px-2 rounded-lg bg-canvas border border-line hover:border-accent/50 text-[11px] font-medium text-accent flex items-center justify-center gap-1 whitespace-nowrap"
                  >
                    <Download className="w-3 h-3 shrink-0" />
                    Archive
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setDeleteProjectTarget(activeProject);
                    }}
                    data-testid="project-delete-btn"
                    className="h-7 px-2.5 rounded-lg bg-err/10 border border-err/35 hover:bg-err/20 text-[11px] font-medium text-err flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3 h-3 shrink-0" />
                    Delete
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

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
          <div className="relative" ref={quotaRef}>
            <button
              type="button"
              onClick={() => {
                setQuotaOpen((v) => !v);
                setMenuOpen(false);
              }}
              data-testid="quota-pill"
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

            {quotaOpen && (
              <div className="absolute right-0 top-8 w-56 rounded-xl bg-elevated border border-line-strong shadow-2xl p-3 z-50">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11.5px] font-semibold text-ink">Gemini Quota</span>
                  <button
                    type="button"
                    onClick={() => void refreshUsage()}
                    className="p-1 rounded hover:bg-hover text-ink-muted hover:text-ink"
                    aria-label="Refresh quota"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${usageLoading ? "animate-spin" : ""}`} />
                  </button>
                </div>
                <div className="space-y-2 text-[11.5px]">
                  <QuotaRow label="5-hour remaining" pct={quota.fiveHourPct} />
                  <QuotaRow label="Weekly remaining" pct={quota.weeklyPct} />
                </div>
                {usage?.stale ? (
                  <p className="mt-2 text-[10px] text-warn">
                    Showing cached snapshot (refresh timed out or failed).
                  </p>
                ) : (
                  usage?.cached && (
                    <p className="mt-2 text-[10px] text-ink-dim">Cached from bridge (60s TTL)</p>
                  )
                )}
                <button
                  type="button"
                  onClick={() => {
                    setQuotaOpen(false);
                    setAuthModalOpen(true);
                  }}
                  data-testid="quota-signin-btn"
                  className="mt-2.5 w-full h-7 px-2 rounded-lg bg-canvas border border-line hover:border-line-strong text-[11px] font-medium text-ink-muted hover:text-ink flex items-center justify-center gap-1.5"
                >
                  <KeyRound className="w-3 h-3 text-accent shrink-0" />
                  <span>{authenticated === false ? "Sign in to Antigravity" : "Account Sign-In"}</span>
                </button>
              </div>
            )}
          </div>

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
