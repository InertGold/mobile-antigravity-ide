import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Globe,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  Square,
  Terminal,
  X,
} from "lucide-react";
import {
  fetchPreviewPorts,
  fetchProcessLogs,
  fetchProcessScripts,
  restartProcess,
  startProcess,
  stopProcess,
} from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type {
  ManagedProcessInfo,
  ProcessLogEntry,
  ProcessScriptsResponse,
} from "../types.ts";

export function ProcessSheet() {
  const open = useIdeStore((s) => s.processSheetOpen);
  const focusId = useIdeStore((s) => s.processSheetFocusId);
  const setOpen = useIdeStore((s) => s.setProcessSheetOpen);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const processes = useIdeStore((s) => s.processes);
  const refreshProcesses = useIdeStore((s) => s.refreshProcesses);
  const openPreviewForPort = useIdeStore((s) => s.openPreviewForPort);
  const attachContextAndOpenChat = useIdeStore((s) => s.attachContextAndOpenChat);
  const showToast = useIdeStore((s) => s.showToast);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const [scriptsInfo, setScriptsInfo] = useState<ProcessScriptsResponse | null>(null);
  const [detectedPorts, setDetectedPorts] = useState<number[]>([]);
  const [customCmd, setCustomCmd] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(focusId);

  // Sync focus target when opened from Preview "Logs / Send Errors"
  useEffect(() => {
    if (focusId) {
      setExpandedId(focusId);
    }
  }, [focusId]);

  useEffect(() => {
    if (!open || !activeProject) return;
    let cancelled = false;
    fetchProcessScripts(activeProject.name)
      .then((res) => {
        if (!cancelled) setScriptsInfo(res);
      })
      .catch(() => {
        if (!cancelled) setScriptsInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeProject]);

  // Poll processes and active listening ports every 3s while sheet is visible
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const poll = () => {
      void refreshProcesses();
      void fetchPreviewPorts()
        .then((ports) => {
          if (!cancelled) setDetectedPorts(ports);
        })
        .catch(() => {
          // keep previous list on transient blip
        });
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, refreshProcesses]);

  if (!open) return null;

  const runningProcs = processes.filter((p) => p.status === "running");
  const totalRamMiB = Math.round(runningProcs.reduce((sum, p) => sum + (p.rssMiB || 0), 0));
  const managedRunningPorts = new Set<number>();
  for (const proc of runningProcs) {
    for (const port of proc.detectedPorts) {
      managedRunningPorts.add(port);
    }
  }
  const externalPorts = detectedPorts.filter((port) => !managedRunningPorts.has(port));

  const confirmProcessStarted = async (proc: ManagedProcessInfo) => {
    setExpandedId(proc.id);
    await new Promise((resolve) => window.setTimeout(resolve, 500));
    await refreshProcesses();
    const latest = useIdeStore.getState().processes.find((p) => p.id === proc.id) ?? proc;
    if (latest.status === "running") {
      showToast("ok", `Started ${latest.label}`);
    } else {
      const exitSuffix = latest.exitCode !== null ? ` (exit ${latest.exitCode})` : "";
      showToast("err", `${latest.label} exited immediately${exitSuffix}`);
    }
  };

  const handleStartScript = async (scriptName: string) => {
    if (!activeProject || starting) return;
    setStarting(`script:${scriptName}`);
    try {
      const proc = await startProcess({ project: activeProject.name, script: scriptName });
      await confirmProcessStarted(proc);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to start script");
    } finally {
      setStarting(null);
    }
  };

  const handleStartStackCmd = async (label: string, command: string) => {
    if (!activeProject || starting) return;
    setStarting(`cmd:${label}`);
    try {
      const proc = await startProcess({ project: activeProject.name, command, label });
      await confirmProcessStarted(proc);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to start command");
    } finally {
      setStarting(null);
    }
  };

  const handleStartCustom = async () => {
    const trimmed = customCmd.trim();
    if (!activeProject || !trimmed || starting) return;
    setStarting("custom");
    try {
      const proc = await startProcess({ project: activeProject.name, command: trimmed });
      setCustomCmd("");
      await confirmProcessStarted(proc);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to start command");
    } finally {
      setStarting(null);
    }
  };

  const handleStop = async (proc: ManagedProcessInfo) => {
    setBusyId(proc.id);
    try {
      await stopProcess(proc.id);
      await refreshProcesses();
      showToast("ok", `Stopped ${proc.label}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to stop process");
    } finally {
      setBusyId(null);
    }
  };

  const handleRestart = async (proc: ManagedProcessInfo) => {
    setBusyId(proc.id);
    try {
      const next = await restartProcess(proc.id);
      await refreshProcesses();
      setExpandedId(next.id);
      showToast("ok", `Restarted ${next.label}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to restart process");
    } finally {
      setBusyId(null);
    }
  };

  const handleSendErrors = (proc: ManagedProcessInfo, logs: ProcessLogEntry[]) => {
    const tail = logs.slice(-30);
    const stderrNotInTail = logs.slice(0, -30).filter((l) => l.stream === "stderr").slice(-15);
    const chosen = stderrNotInTail.length > 0 ? [...stderrNotInTail, ...tail].slice(-35) : tail;

    const formattedLines = chosen.map((l) => `[${l.stream}] ${l.line}`).join("\n");
    const header = [
      `Process: ${proc.label} (${proc.project})`,
      `Command: ${proc.command}`,
      `Status: ${proc.status}${proc.exitCode !== null ? ` (exit ${proc.exitCode})` : ""}`,
      ...(proc.detectedPorts.length > 0 ? [`Ports: ${proc.detectedPorts.join(", ")}`] : []),
      "",
      formattedLines || "(no log output captured yet)",
    ].join("\n");

    attachContextAndOpenChat({
      kind: "process_error",
      title: `Logs: ${proc.label}${proc.exitCode !== null ? ` (exit ${proc.exitCode})` : ""}`,
      filePath: proc.label,
      startLine: 1,
      endLine: Math.max(1, chosen.length),
      snippet: header,
    });
    setOpen(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex flex-col justify-end"
      data-testid="process-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="w-full max-h-[88dvh] bg-surface border-t border-line-strong rounded-t-2xl flex flex-col overflow-hidden pb-safe shadow-2xl"
        data-testid="process-sheet"
      >
        {/* Header */}
        <div className="shrink-0 px-3.5 py-2.5 border-b border-line flex items-center justify-between gap-2 bg-elevated/60">
          <div className="flex items-center gap-2 min-w-0">
            <Server className="w-4 h-4 text-ok shrink-0" />
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-ink truncate">
                Dev Servers &amp; Processes
              </div>
              <div className="text-[10.5px] text-ink-muted tabular-nums">
                {runningProcs.length} running · {totalRamMiB} MiB RAM (max 3)
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                void refreshProcesses();
                void fetchPreviewPorts().then(setDetectedPorts).catch(() => {});
              }}
              className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center"
              aria-label="Refresh processes"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              data-testid="process-sheet-close"
              className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center"
              aria-label="Close process manager"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3.5">
          {/* Quick Start */}
          {activeProject && (
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-dim">
                  Quick Start · {activeProject.name}
                </span>
                {scriptsInfo && scriptsInfo.stackHints.length > 0 && (
                  <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                    {scriptsInfo.stackHints.map((hint) => (
                      <span
                        key={hint}
                        className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[9.5px] font-medium shrink-0"
                      >
                        {hint}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {scriptsInfo && scriptsInfo.scripts.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {scriptsInfo.scripts.map((s) => {
                    const isBusy =
                      starting === (s.source === "package.json" ? `script:${s.name}` : `cmd:${s.name}`);
                    return (
                      <button
                        key={`${s.source}:${s.name}`}
                        type="button"
                        disabled={Boolean(starting)}
                        data-testid={`quick-script-${s.name}`}
                        onClick={() =>
                          s.source === "package.json"
                            ? void handleStartScript(s.name)
                            : void handleStartStackCmd(s.name, s.command)
                        }
                        className="h-8 px-2.5 rounded-lg bg-elevated border border-line hover:border-ok/50 text-[12px] font-mono text-ink flex items-center gap-1.5 disabled:opacity-50"
                        title={s.hint || s.command}
                      >
                        <Play className="w-3 h-3 text-ok shrink-0" />
                        {isBusy ? "Starting…" : s.name}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Custom command runner */}
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={customCmd}
                  onChange={(e) => setCustomCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleStartCustom();
                  }}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-testid="process-custom-cmd-input"
                  placeholder="Custom command (e.g. bun run dev)"
                  className="flex-1 h-9 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                />
                <button
                  type="button"
                  disabled={!customCmd.trim() || Boolean(starting)}
                  onClick={() => void handleStartCustom()}
                  data-testid="process-custom-run-btn"
                  className="h-9 px-3 rounded-lg bg-ok/20 border border-ok/40 text-ok text-[12px] font-semibold hover:bg-ok/30 disabled:opacity-40 shrink-0 flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run
                </button>
              </div>
            </section>
          )}

          {/* Detected External Active Ports */}
          {externalPorts.length > 0 && (
            <section className="space-y-2" data-testid="detected-active-ports">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-dim">
                Detected Active Ports
              </div>
              <div className="space-y-1.5">
                {externalPorts.map((port) => (
                  <div
                    key={port}
                    data-testid={`detected-port-row-${port}`}
                    className="rounded-xl bg-elevated border border-line px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-ok shrink-0" />
                      <span className="text-[12.5px] font-mono font-semibold text-ink">
                        :{port}
                      </span>
                      <span className="text-[11px] text-ink-muted truncate">
                        Running outside manager
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => openPreviewForPort(port)}
                      data-testid={`detected-port-preview-${port}`}
                      className="h-8 px-2.5 rounded-lg bg-ok/15 border border-ok/35 text-ok text-[11.5px] font-semibold hover:bg-ok/25 flex items-center gap-1 shrink-0"
                    >
                      <Globe className="w-3.5 h-3.5 shrink-0" />
                      Preview
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Managed Processes List */}
          <section className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-dim">
              Managed Processes
            </div>

            {processes.length === 0 ? (
              <div className="rounded-xl bg-canvas/70 border border-line px-4 py-6 text-center text-[12.5px] text-ink-muted">
                No dev servers running or recently exited.
              </div>
            ) : (
              <div className="space-y-2">
                {processes.map((proc) => (
                  <ProcessCard
                    key={proc.id}
                    proc={proc}
                    expanded={expandedId === proc.id}
                    busy={busyId === proc.id}
                    onToggleLogs={() =>
                      setExpandedId((cur) => (cur === proc.id ? null : proc.id))
                    }
                    onStop={() => void handleStop(proc)}
                    onRestart={() => void handleRestart(proc)}
                    onOpenPort={(port) => openPreviewForPort(port)}
                    onSendErrors={(logs) => handleSendErrors(proc, logs)}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function ProcessCard({
  proc,
  expanded,
  busy,
  onToggleLogs,
  onStop,
  onRestart,
  onOpenPort,
  onSendErrors,
}: {
  proc: ManagedProcessInfo;
  expanded: boolean;
  busy: boolean;
  onToggleLogs: () => void;
  onStop: () => void;
  onRestart: () => void;
  onOpenPort: (port: number) => void;
  onSendErrors: (logs: ProcessLogEntry[]) => void;
}) {
  const [logs, setLogs] = useState<ProcessLogEntry[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const statusColor =
    proc.status === "running"
      ? "bg-ok/15 text-ok border-ok/35"
      : proc.status === "failed"
        ? "bg-err/15 text-err border-err/35"
        : "bg-elevated text-ink-muted border-line";

  // Fetch initial tail and open lightweight SSE stream while expanded
  useEffect(() => {
    if (!expanded) return;
    let closed = false;
    let source: EventSource | null = null;

    if (proc.status === "running" && typeof EventSource !== "undefined") {
      setLogs([]);
      setLoadingLogs(true);
      source = new EventSource(`/api/processes/${encodeURIComponent(proc.id)}/logs/stream?tail=200`);
      source.addEventListener("log", (ev) => {
        if (closed) return;
        setLoadingLogs(false);
        try {
          const entry = JSON.parse((ev as MessageEvent).data) as ProcessLogEntry;
          setLogs((prev) => {
            if (prev.some((l) => l.seq === entry.seq)) return prev;
            const next = [...prev, entry];
            return next.length > 500 ? next.slice(-500) : next;
          });
        } catch {
          // ignore malformed line
        }
      });
      source.addEventListener("exit", () => {
        source?.close();
      });
      source.onerror = () => {
        source?.close();
        if (closed) return;
        // Fallback to one-shot HTTP tail fetch
        void fetchProcessLogs(proc.id, 200)
          .then((res) => {
            if (!closed) {
              setLogs(res.logs);
              setLoadingLogs(false);
            }
          })
          .catch(() => {
            if (!closed) setLoadingLogs(false);
          });
      };
    } else {
      setLoadingLogs(true);
      void fetchProcessLogs(proc.id, 200)
        .then((res) => {
          if (!closed) {
            setLogs(res.logs);
            setLoadingLogs(false);
          }
        })
        .catch(() => {
          if (!closed) setLoadingLogs(false);
        });
    }

    return () => {
      closed = true;
      source?.close();
    };
  }, [expanded, proc.id, proc.status]);

  // Auto-scroll log viewer to bottom on new lines
  useEffect(() => {
    const el = logBoxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  return (
    <div
      data-testid="process-card"
      data-process-status={proc.status}
      className="rounded-xl bg-elevated border border-line overflow-hidden"
    >
      <div className="p-2.5 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[12.5px] font-semibold text-ink truncate">
                {proc.label}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded-full border text-[9.5px] font-semibold uppercase tracking-wide ${statusColor}`}
              >
                {proc.status}
                {proc.exitCode !== null && proc.status !== "running" ? ` (${proc.exitCode})` : ""}
              </span>
            </div>
            <div className="text-[11px] font-mono text-ink-muted truncate mt-0.5">
              {proc.command}
            </div>
            <div className="flex items-center gap-2 text-[10.5px] text-ink-dim mt-1 flex-wrap tabular-nums">
              <span>{proc.project}</span>
              <span>PID {proc.pid}</span>
              <span>{proc.rssMiB.toFixed(1)} MiB</span>
            </div>
          </div>
        </div>

        {/* Detected port badges */}
        {proc.detectedPorts.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {proc.detectedPorts.map((port) => (
              <button
                key={port}
                type="button"
                onClick={() => onOpenPort(port)}
                data-testid={`process-port-badge-${port}`}
                className="h-6 px-2 rounded-full bg-ok/15 border border-ok/35 text-ok text-[11px] font-mono flex items-center gap-1 hover:bg-ok/25"
              >
                <Globe className="w-3 h-3 shrink-0" />
                :{port}
              </button>
            ))}
          </div>
        )}

        {/* Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleLogs}
            data-testid="process-toggle-logs-btn"
            className={`h-7 px-2.5 rounded-lg border text-[11px] font-medium flex items-center gap-1 ${
              expanded
                ? "bg-accent/15 border-accent/40 text-accent"
                : "bg-canvas border-line text-ink hover:border-line-strong"
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            {expanded ? "Hide Logs" : "Logs"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onRestart}
            data-testid="process-restart-btn"
            className="h-7 px-2.5 rounded-lg bg-canvas border border-line hover:border-line-strong text-[11px] font-medium text-ink flex items-center gap-1 disabled:opacity-40"
          >
            <RotateCw className={`w-3 h-3 ${busy ? "animate-spin" : ""}`} />
            Restart
          </button>

          {proc.status === "running" && (
            <button
              type="button"
              disabled={busy}
              onClick={onStop}
              data-testid="process-stop-btn"
              className="h-7 px-2.5 rounded-lg bg-err/15 border border-err/35 hover:bg-err/25 text-[11px] font-medium text-err flex items-center gap-1 disabled:opacity-40 ml-auto"
            >
              <Square className="w-3 h-3 fill-current" />
              Stop
            </button>
          )}
        </div>
      </div>

      {/* Expandable Live Log Viewer */}
      {expanded && (
        <div className="border-t border-line bg-canvas">
          <div
            ref={logBoxRef}
            data-testid="process-log-viewer"
            className="max-h-56 overflow-y-auto px-2.5 py-2 font-mono text-[11px] leading-relaxed space-y-0.5"
          >
            {loadingLogs && logs.length === 0 ? (
              <div className="text-ink-dim">Connecting to log stream…</div>
            ) : logs.length === 0 ? (
              <div className="text-ink-dim">No output yet.</div>
            ) : (
              logs.map((entry) => (
                <div
                  key={entry.seq}
                  className={`whitespace-pre-wrap break-all ${
                    entry.stream === "stderr" ? "text-err/95" : "text-ink"
                  }`}
                >
                  {entry.stream === "stderr" && (
                    <span className="text-[9.5px] px-1 mr-1 rounded bg-err/15 text-err">err</span>
                  )}
                  {entry.line}
                </div>
              ))
            )}
          </div>

          <div className="px-2.5 py-2 border-t border-line bg-surface/80 flex items-center justify-between gap-2">
            <span className="text-[10.5px] text-ink-dim tabular-nums">
              {logs.length} line{logs.length === 1 ? "" : "s"}
            </span>
            <button
              type="button"
              onClick={() => onSendErrors(logs)}
              data-testid="send-errors-to-chat-btn"
              className="h-8 px-3 rounded-lg bg-warn/20 border border-warn/45 text-warn text-[11.5px] font-semibold hover:bg-warn/30 flex items-center gap-1.5"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              Send Errors to Antigravity
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
