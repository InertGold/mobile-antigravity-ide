import { useEffect, useRef, useState } from "react";
import { ChevronDown, FolderPlus, Gauge, GitBranch, Plus, RefreshCw } from "lucide-react";
import { parseQuotaFromUsage } from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";

export function TopBar() {
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const selectProject = useIdeStore((s) => s.selectProject);
  const setProjectModalOpen = useIdeStore((s) => s.setProjectModalOpen);
  const wsState = useIdeStore((s) => s.wsState);
  const gitStatus = useIdeStore((s) => s.gitStatus);
  const setGitSheetOpen = useIdeStore((s) => s.setGitSheetOpen);
  const usage = useIdeStore((s) => s.usage);
  const usageLoading = useIdeStore((s) => s.usageLoading);
  const refreshUsage = useIdeStore((s) => s.refreshUsage);

  const [menuOpen, setMenuOpen] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const quotaRef = useRef<HTMLDivElement | null>(null);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const quota = parseQuotaFromUsage(usage);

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
      <div className="h-12 px-2 flex items-center justify-between gap-1 w-full overflow-visible">
        {/* Project selector */}
        <div className="relative flex-1 min-w-0 max-w-[122px]" ref={menuRef}>
          <button
            type="button"
            onClick={() => {
              setMenuOpen((v) => !v);
              setQuotaOpen(false);
            }}
            data-testid="project-selector"
            className="w-full h-8 px-2 rounded-lg bg-elevated border border-line hover:border-line-strong flex items-center justify-between gap-1 text-left transition-colors"
            aria-label="Select project"
          >
            <span className="text-[12px] font-medium text-ink truncate">
              {activeProject ? activeProject.name : "No project"}
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-ink-muted shrink-0" />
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
              className="h-7 px-1.5 rounded-full bg-elevated border border-line hover:border-line-strong flex items-center gap-1 text-[10.5px] font-medium text-ink transition-colors whitespace-nowrap max-w-[92px]"
              title="Open Git Control"
              aria-label="Open Git control sheet"
            >
              <GitBranch className="w-3 h-3 text-accent shrink-0" />
              <span className="truncate font-mono max-w-[46px]">
                {gitStatus?.initialized ? gitStatus.branch || "HEAD" : "Git"}
              </span>
              {gitStatus && gitStatus.dirtyCount > 0 && (
                <span
                  data-testid="git-dirty-count"
                  className="min-w-[15px] h-[15px] px-1 rounded-full bg-warn/20 text-warn text-[9.5px] font-bold flex items-center justify-center tabular-nums leading-none shrink-0"
                >
                  {gitStatus.dirtyCount}
                </span>
              )}
            </button>
          )}

          {/* Quota pill */}
          <div className="relative" ref={quotaRef}>
            <button
              type="button"
              onClick={() => {
                setQuotaOpen((v) => !v);
                setMenuOpen(false);
              }}
              data-testid="quota-pill"
              className="h-7 px-1.5 rounded-full bg-elevated border border-line flex items-center gap-0.5 text-[10.5px] font-medium text-ink-muted hover:text-ink transition-colors whitespace-nowrap"
              title="Remaining quota (5h / weekly)"
            >
              <Gauge className="w-3 h-3 text-accent shrink-0 mr-0.5" />
              <span className="tabular-nums text-ink">
                {quota.fiveHourPct !== null ? `${quota.fiveHourPct}%` : "—"}
              </span>
              <span className="text-ink-dim">/</span>
              <span className="tabular-nums">
                {quota.weeklyPct !== null ? `${quota.weeklyPct}%` : "—"}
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
                {usage?.cached && (
                  <p className="mt-2 text-[10px] text-ink-dim">Cached from bridge (60s TTL)</p>
                )}
              </div>
            )}
          </div>

          {/* WebSocket status pill */}
          <span
            data-testid="ws-status-pill"
            className={`h-7 px-1.5 rounded-full border flex items-center gap-1 text-[10.5px] font-medium whitespace-nowrap ${wsBadge.ring} ${wsBadge.text}`}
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
