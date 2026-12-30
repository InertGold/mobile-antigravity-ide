import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getChunks, unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, lineNumbers } from "@codemirror/view";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  ExternalLink,
  GitCompareArrows,
  Globe,
  Info,
  RefreshCw,
  RotateCcw,
  Send,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  clearPreviewErrors,
  fetchFile,
  fetchGitDiff,
  fetchPreviewErrors,
  fetchPreviewPorts,
  saveFile,
} from "../lib/api.ts";
import {
  computeLineStats,
  deriveSessionView,
  normalizeToRelativePath,
} from "../lib/events.ts";
import { loadLanguageExtension } from "../lib/lang.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type { FileDiffItem, PreviewErrorRecord } from "../types.ts";

const PRESET_PORTS = ["5173", "3000", "8000"];

interface UnifiedDiffEntry extends FileDiffItem {
  source: "acp" | "git";
  relPath: string;
}

function buildPreviewUrlForPort(port: string): string {
  const cleaned = port.trim().replace(/^:/, "");
  return `/preview/${cleaned}/`;
}

const LOCAL_PREVIEW_INPUT_RE =
  /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(\/.*)?$/i;

const PREVIEW_ROUTE_RE = /^\/preview\/(\d{2,5})(?:\/|$)/;

function resolvePreviewInput(
  rawInput: string
): { targetUrl: string; port: string | null } | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (/^:?\d{2,5}$/.test(trimmed)) {
    const port = trimmed.replace(/^:/, "");
    return { targetUrl: buildPreviewUrlForPort(port), port };
  }

  const localMatch = LOCAL_PREVIEW_INPUT_RE.exec(trimmed);
  if (localMatch?.[1]) {
    const port = localMatch[1];
    const subpath = localMatch[2] || "/";
    return { targetUrl: `/preview/${port}${subpath}`, port };
  }

  if (trimmed.startsWith("/preview/")) {
    const routeMatch = PREVIEW_ROUTE_RE.exec(trimmed);
    return {
      targetUrl: trimmed,
      port: routeMatch?.[1] ?? null,
    };
  }

  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return { targetUrl: trimmed, port: null };
  }

  if (trimmed.startsWith("/")) {
    return { targetUrl: trimmed, port: null };
  }

  return { targetUrl: `https://${trimmed}`, port: null };
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function DiffsPreviewTab() {
  const diffSubTab = useIdeStore((s) => s.diffSubTab);
  const setDiffSubTab = useIdeStore((s) => s.setDiffSubTab);
  const events = useIdeStore((s) => s.events);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const gitStatus = useIdeStore((s) => s.gitStatus);
  const resolvedDiffKeys = useIdeStore((s) => s.resolvedDiffKeys);
  const openFile = useIdeStore((s) => s.openFile);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const view = useMemo(() => deriveSessionView(events), [events]);

  const [gitDiffs, setGitDiffs] = useState<UnifiedDiffEntry[]>([]);
  const [gitDiffsLoading, setGitDiffsLoading] = useState(false);

  const acpEntries: UnifiedDiffEntry[] = useMemo(() => {
    return view.diffs
      .filter((d) => !resolvedDiffKeys[d.id])
      .map((d) => ({
        ...d,
        source: "acp" as const,
        relPath: normalizeToRelativePath(d.path, activeProject?.path ?? null),
      }));
  }, [view.diffs, resolvedDiffKeys, activeProject?.path]);

  const acpPathSet = useMemo(
    () => new Set(acpEntries.map((e) => e.relPath)),
    [acpEntries]
  );

  const loadGitUnstagedDiffs = useCallback(async () => {
    if (!activeProject || !gitStatus?.initialized || gitStatus.unstaged.length === 0) {
      setGitDiffs([]);
      return;
    }
    setGitDiffsLoading(true);
    try {
      const targets = gitStatus.unstaged.slice(0, 12);
      const fetched = await Promise.all(
        targets.map(async (f): Promise<UnifiedDiffEntry | null> => {
          try {
            const res = await fetchGitDiff(activeProject.name, f.path, false);
            if (res.truncated || res.oldText === res.newText) return null;
            return {
              id: `git:${activeProject.id}:${f.path}`,
              toolCallId: "git",
              path: f.path,
              relPath: f.path,
              oldText: res.oldText,
              newText: res.newText,
              timestamp: Date.now(),
              eventId: 0,
              source: "git",
            };
          } catch {
            return null;
          }
        })
      );
      setGitDiffs(fetched.filter((x): x is UnifiedDiffEntry => x !== null));
    } finally {
      setGitDiffsLoading(false);
    }
  }, [activeProject, gitStatus]);

  useEffect(() => {
    if (diffSubTab === "diffs") {
      void loadGitUnstagedDiffs();
    }
  }, [diffSubTab, loadGitUnstagedDiffs]);

  const combinedDiffs = useMemo(() => {
    const filteredGit = gitDiffs.filter(
      (g) => !resolvedDiffKeys[g.id] && !acpPathSet.has(g.relPath)
    );
    return [...acpEntries, ...filteredGit];
  }, [acpEntries, gitDiffs, resolvedDiffKeys, acpPathSet]);

  return (
    <div className="flex flex-col h-full w-full min-h-0 overflow-hidden bg-canvas">
      {/* Segmented Sub-Tab Header */}
      <div className="shrink-0 px-3 py-2 bg-surface border-b border-line">
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-canvas border border-line">
          <button
            type="button"
            data-testid="subtab-diffs"
            onClick={() => setDiffSubTab("diffs")}
            className={`h-8 rounded-lg flex items-center justify-center gap-1.5 text-[12.5px] font-medium transition-colors ${
              diffSubTab === "diffs"
                ? "bg-elevated text-ink shadow-sm"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <GitCompareArrows className="w-3.5 h-3.5" />
            Diffs
            {combinedDiffs.length > 0 && (
              <span
                data-testid="diffs-subtab-badge"
                className="px-1.5 py-0.5 rounded-full bg-accent/20 text-accent text-[10px] font-semibold tabular-nums leading-none"
              >
                {combinedDiffs.length}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="subtab-preview"
            onClick={() => setDiffSubTab("preview")}
            className={`h-8 rounded-lg flex items-center justify-center gap-1.5 text-[12.5px] font-medium transition-colors ${
              diffSubTab === "preview"
                ? "bg-elevated text-ink shadow-sm"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            Preview
          </button>
        </div>
      </div>

      {diffSubTab === "diffs" ? (
        <DiffsList
          diffs={combinedDiffs}
          loading={gitDiffsLoading}
          projectId={activeProject?.id ?? null}
          onRefresh={() => void loadGitUnstagedDiffs()}
          onOpenInCode={(relPath) => void openFile(relPath, true)}
        />
      ) : (
        <PreviewPane />
      )}
    </div>
  );
}

function DiffsList({
  diffs,
  loading,
  projectId,
  onRefresh,
  onOpenInCode,
}: {
  diffs: UnifiedDiffEntry[];
  loading: boolean;
  projectId: string | null;
  onRefresh: () => void;
  onOpenInCode: (relPath: string) => void;
}) {
  const showToast = useIdeStore((s) => s.showToast);
  const refreshGitStatus = useIdeStore((s) => s.refreshGitStatus);
  const refreshFiles = useIdeStore((s) => s.refreshFiles);
  const markDiffResolved = useIdeStore((s) => s.markDiffResolved);
  const applyExternalFileSave = useIdeStore((s) => s.applyExternalFileSave);

  const persistDiffChange = useCallback(
    async (
      diff: UnifiedDiffEntry,
      prevDoc: string,
      nextDoc: string,
      label: string
    ): Promise<boolean> => {
      if (!projectId) return false;
      try {
        let contentToWrite = nextDoc;
        if (diff.source === "acp") {
          try {
            const disk = await fetchFile(projectId, diff.relPath);
            if (disk.content !== prevDoc) {
              const firstIdx = disk.content.indexOf(prevDoc);
              if (firstIdx !== -1 && disk.content.indexOf(prevDoc, firstIdx + 1) === -1) {
                contentToWrite =
                  disk.content.slice(0, firstIdx) +
                  nextDoc +
                  disk.content.slice(firstIdx + prevDoc.length);
              } else {
                showToast("err", `File ${diff.relPath} changed on disk; open in Code to edit.`);
                return false;
              }
            }
          } catch {
            // If file doesn't exist yet on disk, write nextDoc directly
          }
        }

        const saved = await saveFile(projectId, diff.relPath, contentToWrite);
        applyExternalFileSave(diff.relPath, contentToWrite, saved.size, saved.modifiedAt);
        void refreshGitStatus();
        void refreshFiles(projectId);
        showToast("ok", `${label} (${diff.relPath})`);
        return true;
      } catch (err) {
        showToast("err", err instanceof Error ? err.message : `Failed to save ${diff.relPath}`);
        return false;
      }
    },
    [projectId, applyExternalFileSave, refreshGitStatus, refreshFiles, showToast]
  );

  if (diffs.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10">
        <div className="w-11 h-11 rounded-2xl bg-elevated border border-line flex items-center justify-center mb-3">
          <GitCompareArrows className="w-5 h-5 text-ink-dim" />
        </div>
        <h3 className="text-[14px] font-semibold text-ink mb-1">
          {loading ? "Loading diffs…" : "No diffs yet"}
        </h3>
        <p className="text-[12.5px] text-ink-muted max-w-[260px] mb-3">
          Agent edits and uncommitted working-tree changes appear here with per-hunk Accept / Reject controls.
        </p>
        <button
          type="button"
          onClick={onRefresh}
          className="h-8 px-3 rounded-lg bg-elevated border border-line text-[11.5px] font-medium text-ink-muted hover:text-ink flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
      {diffs.map((diff) => (
        <DiffCard
          key={diff.id}
          diff={diff}
          onOpenInCode={() => onOpenInCode(diff.relPath)}
          onSaveDoc={async (prevDoc, nextDoc, remainingChunks) => {
            const ok = await persistDiffChange(diff, prevDoc, nextDoc, "Reverted hunk");
            if (ok && remainingChunks === 0) {
              markDiffResolved(diff.id);
              onRefresh();
            }
            return ok;
          }}
          onAllChunksAccepted={() => {
            markDiffResolved(diff.id);
            void refreshGitStatus();
            showToast("ok", `Accepted all hunks in ${diff.relPath}`);
          }}
          onRevertFile={async (currentDoc) => {
            const ok = await persistDiffChange(diff, currentDoc, diff.oldText, "Reverted file");
            if (ok) {
              markDiffResolved(diff.id);
              onRefresh();
            }
          }}
        />
      ))}
    </div>
  );
}

function DiffCard({
  diff,
  onOpenInCode,
  onSaveDoc,
  onAllChunksAccepted,
  onRevertFile,
}: {
  diff: UnifiedDiffEntry;
  onOpenInCode: () => void;
  onSaveDoc: (prevDoc: string, nextDoc: string, remainingChunks: number) => Promise<boolean>;
  onAllChunksAccepted: () => void;
  onRevertFile: (currentDoc: string) => Promise<void>;
}) {
  const stats = computeLineStats(diff.oldText, diff.newText);
  const currentDocRef = useRef<string>(diff.newText);
  const [busy, setBusy] = useState(false);

  return (
    <div
      data-testid="diff-card"
      data-diff-path={diff.relPath}
      className="rounded-xl bg-surface border border-line overflow-hidden"
    >
      <div className="px-3 py-2 bg-elevated border-b border-line space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[12px] font-mono text-ink truncate">{diff.relPath}</span>
              <span className="px-1.5 py-0.5 rounded bg-canvas border border-line text-[9px] font-mono text-ink-dim uppercase shrink-0">
                {diff.source}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[10.5px] font-mono mt-0.5">
              <span className="text-ok">+{stats.added}</span>
              <span className="text-err">-{stats.removed}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenInCode}
            data-testid="diff-open-in-code"
            className="h-7 px-2 rounded-lg bg-canvas border border-line hover:border-line-strong text-[11px] font-medium text-accent flex items-center gap-1 shrink-0"
          >
            <Code2 className="w-3.5 h-3.5" />
            Code
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            data-testid="diff-revert-file-btn"
            onClick={() => {
              setBusy(true);
              void onRevertFile(currentDocRef.current).finally(() => setBusy(false));
            }}
            className="flex-1 h-7 px-2 rounded-lg bg-err/10 border border-err/35 hover:bg-err/20 text-[11px] font-semibold text-err flex items-center justify-center gap-1 disabled:opacity-40"
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            Revert File
          </button>
          <button
            type="button"
            disabled={busy}
            data-testid="diff-accept-all-btn"
            onClick={onAllChunksAccepted}
            className="flex-1 h-7 px-2 rounded-lg bg-ok/10 border border-ok/35 hover:bg-ok/20 text-[11px] font-semibold text-ok flex items-center justify-center gap-1 disabled:opacity-40"
          >
            <Check className="w-3 h-3 shrink-0" />
            Accept All
          </button>
        </div>
      </div>

      <UnifiedDiffEditor
        diff={diff}
        currentDocRef={currentDocRef}
        onSaveDoc={onSaveDoc}
        onAllChunksAccepted={onAllChunksAccepted}
      />
    </div>
  );
}

function UnifiedDiffEditor({
  diff,
  currentDocRef,
  onSaveDoc,
  onAllChunksAccepted,
}: {
  diff: UnifiedDiffEntry;
  currentDocRef: { current: string };
  onSaveDoc: (prevDoc: string, nextDoc: string, remainingChunks: number) => Promise<boolean>;
  onAllChunksAccepted: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onSaveDocRef = useRef(onSaveDoc);
  const onAllAcceptedRef = useRef(onAllChunksAccepted);

  onSaveDocRef.current = onSaveDoc;
  onAllAcceptedRef.current = onAllChunksAccepted;

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;

    let cancelled = false;
    let view: EditorView | null = null;
    currentDocRef.current = diff.newText;

    void loadLanguageExtension(diff.path).then((langExts) => {
      if (cancelled || !hostRef.current) return;
      const state = EditorState.create({
        doc: diff.newText,
        extensions: [
          lineNumbers(),
          oneDark,
          // Keep soft keyboard suppressed while still allowing mergeControls rejectChunk/acceptChunk dispatches
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          ...langExts,
          unifiedMergeView({
            original: diff.oldText,
            highlightChanges: true,
            gutter: true,
            mergeControls: (type, action) => {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className =
                type === "accept" ? "cm-diff-btn-accept" : "cm-diff-btn-reject";
              btn.textContent = type === "accept" ? "Accept" : "Reject";
              btn.setAttribute(
                "data-testid",
                type === "accept" ? "diff-hunk-accept" : "diff-hunk-reject"
              );
              btn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                action(ev);
              });
              return btn;
            },
            collapseUnchanged: { margin: 2, minSize: 4 },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const prevDoc = update.startState.doc.toString();
              const nextDoc = update.state.doc.toString();
              currentDocRef.current = nextDoc;
              const remaining = getChunks(update.state)?.chunks.length ?? 0;
              void onSaveDocRef.current(prevDoc, nextDoc, remaining);
            } else if (update.transactions.some((tr) => tr.isUserEvent("accept"))) {
              const remaining = getChunks(update.state)?.chunks.length ?? 0;
              if (remaining === 0) {
                onAllAcceptedRef.current();
              }
            }
          }),
        ],
      });
      view = new EditorView({ state, parent: hostRef.current });
    });

    return () => {
      cancelled = true;
      view?.destroy();
    };
  }, [diff.id, diff.path, diff.oldText, diff.newText, currentDocRef]);

  return <div ref={hostRef} className="cm-diff-host" data-testid="unified-merge-view" />;
}

function PreviewPane() {
  const processes = useIdeStore((s) => s.processes);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const previewPort = useIdeStore((s) => s.previewPort);
  const setPreviewPort = useIdeStore((s) => s.setPreviewPort);
  const setProcessSheetOpen = useIdeStore((s) => s.setProcessSheetOpen);
  const attachContextAndOpenChat = useIdeStore((s) => s.attachContextAndOpenChat);
  const showToast = useIdeStore((s) => s.showToast);
  const overlayOpen = useIdeStore(
    (s) =>
      s.gitSheetOpen ||
      s.processSheetOpen ||
      s.configSheetOpen ||
      s.projectModalOpen ||
      s.authModalOpen ||
      s.artifactsOpen ||
      s.deleteProjectTarget !== null
  );

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const [urlInput, setUrlInput] = useState<string>("");
  const [activeUrl, setActiveUrl] = useState<string>("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [probedPorts, setProbedPorts] = useState<number[]>([]);

  // Runtime browser error capture state
  const [browserErrors, setBrowserErrors] = useState<PreviewErrorRecord[]>([]);
  const [errorsExpanded, setErrorsExpanded] = useState<boolean>(false);
  const [userCollapsedErrors, setUserCollapsedErrors] = useState<boolean>(false);

  const loadProbedPorts = useCallback(async () => {
    try {
      const ports = await fetchPreviewPorts();
      setProbedPorts(ports);
    } catch {
      // Ignore transient polling failures
    }
  }, []);

  useEffect(() => {
    void loadProbedPorts();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadProbedPorts();
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadProbedPorts]);

  const loadBrowserErrors = useCallback(async () => {
    if (!activeProject) {
      setBrowserErrors([]);
      return;
    }
    try {
      const res = await fetchPreviewErrors(activeProject.name);
      setBrowserErrors(res.errors);
      if (res.errors.length > 0 && !userCollapsedErrors) {
        setErrorsExpanded(true);
      }
      if (res.errors.length === 0) {
        setUserCollapsedErrors(false);
      }
    } catch {
      // Ignore transient polling failures
    }
  }, [activeProject, userCollapsedErrors]);

  useEffect(() => {
    void loadBrowserErrors();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadBrowserErrors();
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [loadBrowserErrors]);

  const handleClearErrors = async () => {
    if (!activeProject) return;
    try {
      await clearPreviewErrors(activeProject.name);
      setBrowserErrors([]);
      setErrorsExpanded(false);
      setUserCollapsedErrors(false);
      showToast("ok", "Cleared captured browser errors");
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to clear errors");
    }
  };

  const handleSendErrorsToChat = () => {
    if (browserErrors.length === 0) return;
    const formatted = browserErrors
      .slice(0, 10)
      .map((err, i) => {
        const meta = [err.kind, err.status ? `HTTP ${err.status}` : null, err.url || null]
          .filter(Boolean)
          .join(" · ");
        return `#${i + 1} [${meta}] ${err.message}${err.stack ? `\n${err.stack}` : ""}`;
      })
      .join("\n\n");

    attachContextAndOpenChat({
      kind: "browser_error",
      title: `Browser Errors (${browserErrors.length})`,
      filePath: activeProject?.name ?? "preview",
      startLine: 1,
      endLine: browserErrors.length,
      snippet: formatted,
    });
  };

  const handleCopyErrorScriptTag = async () => {
    if (!activeProject) return;
    const tag = `<script src="${window.location.origin}/api/preview/capture.js?project=${encodeURIComponent(activeProject.name)}"></script>`;
    const ok = await copyTextSafe(tag);
    showToast(
      ok ? "ok" : "err",
      ok ? "Copied error capture <script> tag" : "Clipboard copy failed"
    );
  };

  const runningDetectedPorts = useMemo(() => {
    const portMap = new Map<number, { port: number; processId: string | null; label: string; isActiveProject: boolean }>();
    for (const proc of processes) {
      if (proc.status !== "running") continue;
      for (const port of proc.detectedPorts) {
        const isActiveProject = Boolean(activeProject && proc.project === activeProject.name);
        if (!portMap.has(port) || isActiveProject) {
          portMap.set(port, {
            port,
            processId: proc.id,
            label: proc.label,
            isActiveProject,
          });
        }
      }
    }
    for (const port of probedPorts) {
      if (!portMap.has(port)) {
        portMap.set(port, {
          port,
          processId: null,
          label: `Live local server :${port}`,
          isActiveProject: false,
        });
      }
    }
    return Array.from(portMap.values()).sort((a, b) => {
      if (a.isActiveProject !== b.isActiveProject) return a.isActiveProject ? -1 : 1;
      return a.port - b.port;
    });
  }, [processes, activeProject, probedPorts]);

  const activePortsSet = useMemo(
    () => new Set(runningDetectedPorts.map((d) => String(d.port))),
    [runningDetectedPorts]
  );

  const loadPort = (port: string) => {
    const cleaned = port.trim().replace(/^:/, "");
    if (!/^\d{2,5}$/.test(cleaned)) return;
    const target = buildPreviewUrlForPort(cleaned);
    setPreviewPort(cleaned);
    setUrlInput(target);
    setActiveUrl(target);
    setReloadNonce((n) => n + 1);
  };

  useEffect(() => {
    if (previewPort && /^\d{2,5}$/.test(previewPort)) {
      const target = buildPreviewUrlForPort(previewPort);
      setUrlInput(target);
      setActiveUrl(target);
      setReloadNonce((n) => n + 1);
    }
  }, [previewPort]);

  const applyUrl = () => {
    const resolved = resolvePreviewInput(urlInput);
    if (!resolved) return;
    setPreviewPort(resolved.port);
    setUrlInput(resolved.targetUrl);
    setActiveUrl(resolved.targetUrl);
    setReloadNonce((n) => n + 1);
  };

  const openLogsForCurrent = () => {
    const match = runningDetectedPorts.find(
      (d) => previewPort && String(d.port) === previewPort
    ) ?? runningDetectedPorts.find((d) => d.processId !== null);
    setProcessSheetOpen(true, match?.processId ?? null);
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* URL & Port Controls */}
      <div className="shrink-0 p-2.5 bg-surface border-b border-line space-y-2">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") applyUrl();
            }}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-testid="preview-url-input"
            placeholder="Port (e.g. 5173), localhost URL, or https://..."
            className="flex-1 h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
          />
          <button
            type="button"
            onClick={applyUrl}
            data-testid="preview-go-btn"
            className="h-8 px-2.5 rounded-lg bg-accent-dim text-white text-[11.5px] font-medium hover:bg-accent shrink-0"
          >
            Go
          </button>
          <button
            type="button"
            disabled={!activeUrl}
            onClick={() => {
              void loadProbedPorts();
              setReloadNonce((n) => n + 1);
            }}
            className="h-8 w-8 rounded-lg bg-elevated border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0 disabled:opacity-40"
            aria-label="Reload preview"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Detected + Preset Port Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar" data-testid="preview-port-chips">
          {runningDetectedPorts.map((item) => {
            const selected = previewPort === String(item.port);
            return (
              <button
                key={`${item.processId ?? "probed"}:${item.port}`}
                type="button"
                data-testid={`preview-detected-port-${item.port}`}
                onClick={() => loadPort(String(item.port))}
                className={`h-6 px-2 rounded-full border text-[11px] font-mono flex items-center gap-1 shrink-0 transition-colors ${
                  selected
                    ? "bg-ok/20 border-ok/50 text-ok"
                    : "bg-ok/10 border-ok/30 text-ok hover:bg-ok/20"
                }`}
                title={`${item.label} (detected live port)`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-ok shrink-0 animate-pulse" />
                :{item.port}
              </button>
            );
          })}
          {PRESET_PORTS.filter((p) => !activePortsSet.has(p)).map((port) => (
            <button
              key={port}
              type="button"
              onClick={() => loadPort(port)}
              className="h-6 px-2.5 rounded-full bg-elevated border border-line hover:border-line-strong text-[11px] font-mono text-ink-muted hover:text-ink shrink-0"
            >
              :{port}
            </button>
          ))}
        </div>

        {/* Quick Actions */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={openLogsForCurrent}
            data-testid="preview-open-logs-btn"
            className="h-7 px-2.5 rounded-lg bg-elevated border border-line hover:border-line-strong text-[11px] font-medium text-ink-muted hover:text-ink flex items-center gap-1.5 shrink-0"
          >
            <Terminal className="w-3.5 h-3.5 text-warn shrink-0" />
            Logs / Send Errors
          </button>

          {activeUrl ? (
            <a
              href={activeUrl}
              target="_blank"
              rel="noreferrer"
              data-testid="preview-new-tab-btn"
              className="h-7 px-2.5 rounded-lg bg-elevated border border-line hover:border-accent/50 text-[11px] font-medium text-accent flex items-center gap-1.5 shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              Open in New Tab
            </a>
          ) : (
            <span className="text-[10.5px] text-ink-dim truncate">
              Same-origin preview proxy via :8787
            </span>
          )}
        </div>

        {/* Browser Runtime Errors Bar */}
        {activeProject && (
          <div
            data-testid="preview-errors-panel"
            className={`rounded-xl border overflow-hidden ${
              browserErrors.length > 0
                ? "bg-err/10 border-err/35"
                : "bg-canvas border-line"
            }`}
          >
            <div className="px-2.5 py-1.5 flex items-center justify-between gap-1.5">
              <button
                type="button"
                data-testid="preview-errors-toggle"
                onClick={() => {
                  setErrorsExpanded((v) => {
                    const next = !v;
                    setUserCollapsedErrors(!next);
                    return next;
                  });
                }}
                className={`flex items-center gap-1.5 text-[11px] font-semibold min-w-0 ${
                  browserErrors.length > 0 ? "text-err" : "text-ink-muted"
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  Browser Errors ({browserErrors.length})
                </span>
                {errorsExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleCopyErrorScriptTag()}
                data-testid="copy-error-script-btn"
                className="h-6 px-2 rounded-md bg-elevated border border-line hover:border-accent/40 text-[10.5px] font-medium text-accent flex items-center gap-1 shrink-0 whitespace-nowrap"
              >
                <Copy className="w-3 h-3 shrink-0" />
                Copy Script Tag
              </button>
            </div>

            {errorsExpanded && (
              <div className="border-t border-line/70 px-2.5 py-2 space-y-2 bg-canvas/80">
                {browserErrors.length === 0 ? (
                  <p className="text-[11px] text-ink-dim leading-snug">
                    No client-side errors captured yet. Paste the copied{" "}
                    <code className="font-mono text-ink-muted">&lt;script&gt;</code> tag into your app&apos;s HTML to capture runtime errors, rejections, and failed fetches.
                  </p>
                ) : (
                  <>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleSendErrorsToChat}
                        data-testid="send-browser-errors-btn"
                        className="flex-1 h-7 px-2.5 rounded-lg bg-err/20 border border-err/40 hover:bg-err/30 text-[11px] font-semibold text-err flex items-center justify-center gap-1.5"
                      >
                        <Send className="w-3 h-3 shrink-0" />
                        Send to Antigravity
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleClearErrors()}
                        data-testid="clear-browser-errors-btn"
                        className="h-7 px-2.5 rounded-lg bg-elevated border border-line text-[11px] font-medium text-ink-muted hover:text-ink flex items-center gap-1 shrink-0"
                      >
                        <Trash2 className="w-3 h-3 shrink-0" />
                        Clear
                      </button>
                    </div>

                    <div className="max-h-36 overflow-y-auto space-y-1.5">
                      {browserErrors.map((err) => (
                        <div
                          key={err.id}
                          data-testid="browser-error-row"
                          className="rounded-lg bg-surface border border-line px-2 py-1.5 text-[10.5px] font-mono space-y-0.5"
                        >
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-1.5 py-0.5 rounded bg-err/15 text-err uppercase text-[9px] font-bold">
                              {err.kind}
                            </span>
                            {typeof err.status === "number" && err.status > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-warn/15 text-warn text-[9px] font-bold">
                                HTTP {err.status}
                              </span>
                            )}
                            <span className="text-ink-dim text-[9.5px] truncate flex-1">
                              {err.url || ""}
                            </span>
                          </div>
                          <div className="text-ink break-words leading-snug">{err.message}</div>
                          {err.stack && (
                            <pre className="text-ink-dim text-[9.5px] leading-tight overflow-x-auto max-h-14 m-0 whitespace-pre-wrap break-all">
                              {err.stack}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {!activeUrl && runningDetectedPorts.length === 0 && (
          <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-elevated/70 border border-line text-[10.5px] text-ink-muted leading-snug">
            <Info className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
            <span>
              Dev servers on local ports auto-proxy through <strong className="text-ink">/preview/&lt;port&gt;/</strong>. No extra port forwarding needed.
            </span>
          </div>
        )}
      </div>

      {/* Sandboxed Preview Frame (unmounted while modal sheets are open so native OOPIF error surfaces never bleed over overlays) */}
      <div className="flex-1 min-h-0 bg-canvas relative">
        {activeUrl ? (
          overlayOpen ? (
            <div className="w-full h-full bg-canvas" />
          ) : (
            <iframe
              key={`${activeUrl}:${reloadNonce}`}
              src={activeUrl}
              title="Live Preview"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              className="w-full h-full border-0 bg-white"
            />
          )
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center px-6">
            <Globe className="w-8 h-8 text-ink-dim mb-2.5" />
            <p className="text-[13.5px] font-medium text-ink mb-1">Smart Live Preview</p>
            <p className="text-[12px] text-ink-muted max-w-[270px] leading-relaxed">
              {runningDetectedPorts.length > 0
                ? "Tap a live green port chip above to preview your running dev server."
                : "Start a dev server from the top bar or enter a port/URL above to preview it."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
