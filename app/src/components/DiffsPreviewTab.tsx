import { useEffect, useMemo, useRef, useState } from "react";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, lineNumbers } from "@codemirror/view";
import {
  Code2,
  ExternalLink,
  GitCompareArrows,
  Globe,
  Info,
  RefreshCw,
  Terminal,
} from "lucide-react";
import {
  computeLineStats,
  deriveSessionView,
  normalizeToRelativePath,
} from "../lib/events.ts";
import { loadLanguageExtension } from "../lib/lang.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type { FileDiffItem } from "../types.ts";

const PRESET_PORTS = ["5173", "3000", "8000"];

function isCodespacesHost(hostname: string): boolean {
  return /^.+-\d+\.app\.github\.dev$/.test(hostname);
}

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

function buildPreviewUrlForPort(port: string): string {
  const { hostname } = window.location;
  // GitHub Codespaces forwarded port subdomain: <name>-8787.app.github.dev -> https://<name>-<P>.app.github.dev
  if (isCodespacesHost(hostname)) {
    const replaced = hostname.replace(/-\d+\.app\.github\.dev$/, `-${port}.app.github.dev`);
    return `https://${replaced}`;
  }
  if (isLocalHost(hostname)) {
    return `http://localhost:${port}`;
  }
  return `http://${hostname}:${port}`;
}

export function DiffsPreviewTab() {
  const diffSubTab = useIdeStore((s) => s.diffSubTab);
  const setDiffSubTab = useIdeStore((s) => s.setDiffSubTab);
  const events = useIdeStore((s) => s.events);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const openFile = useIdeStore((s) => s.openFile);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const view = useMemo(() => deriveSessionView(events), [events]);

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
            {view.diffs.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-accent/20 text-accent text-[10px] font-semibold tabular-nums leading-none">
                {view.diffs.length}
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
          diffs={view.diffs}
          projectPath={activeProject?.path ?? null}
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
  projectPath,
  onOpenInCode,
}: {
  diffs: FileDiffItem[];
  projectPath: string | null;
  onOpenInCode: (relPath: string) => void;
}) {
  if (diffs.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10">
        <div className="w-11 h-11 rounded-2xl bg-elevated border border-line flex items-center justify-center mb-3">
          <GitCompareArrows className="w-5 h-5 text-ink-dim" />
        </div>
        <h3 className="text-[14px] font-semibold text-ink mb-1">No diffs yet</h3>
        <p className="text-[12.5px] text-ink-muted max-w-[260px]">
          File edits made by Antigravity during this session will appear here as inline unified diffs.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
      {diffs.map((diff) => {
        const relPath = normalizeToRelativePath(diff.path, projectPath);
        const stats = computeLineStats(diff.oldText, diff.newText);
        return (
          <div
            key={diff.id}
            data-testid="diff-card"
            className="rounded-xl bg-surface border border-line overflow-hidden"
          >
            <div className="px-3 py-2 bg-elevated border-b border-line flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-mono text-ink truncate">{relPath}</div>
                <div className="flex items-center gap-2 text-[10.5px] font-mono mt-0.5">
                  <span className="text-ok">+{stats.added}</span>
                  <span className="text-err">-{stats.removed}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenInCode(relPath)}
                data-testid="diff-open-in-code"
                className="h-7 px-2.5 rounded-lg bg-canvas border border-line hover:border-line-strong text-[11px] font-medium text-accent flex items-center gap-1 shrink-0"
              >
                <Code2 className="w-3.5 h-3.5" />
                Code
              </button>
            </div>

            <UnifiedDiffEditor diff={diff} />
          </div>
        );
      })}
    </div>
  );
}

function UnifiedDiffEditor({ diff }: { diff: FileDiffItem }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;

    let cancelled = false;
    let view: EditorView | null = null;

    void loadLanguageExtension(diff.path).then((langExts) => {
      if (cancelled || !hostRef.current) return;
      const state = EditorState.create({
        doc: diff.newText,
        extensions: [
          lineNumbers(),
          oneDark,
          EditorView.editable.of(false),
          EditorState.readOnly.of(true),
          EditorView.lineWrapping,
          ...langExts,
          unifiedMergeView({
            original: diff.oldText,
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
            collapseUnchanged: { margin: 2, minSize: 4 },
          }),
        ],
      });
      view = new EditorView({ state, parent: hostRef.current });
    });

    return () => {
      cancelled = true;
      view?.destroy();
    };
  }, [diff.id, diff.path, diff.oldText, diff.newText]);

  return <div ref={hostRef} className="cm-diff-host" data-testid="unified-merge-view" />;
}

function PreviewPane() {
  const processes = useIdeStore((s) => s.processes);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const previewPort = useIdeStore((s) => s.previewPort);
  const setPreviewPort = useIdeStore((s) => s.setPreviewPort);
  const setProcessSheetOpen = useIdeStore((s) => s.setProcessSheetOpen);
  const overlayOpen = useIdeStore(
    (s) =>
      s.gitSheetOpen ||
      s.processSheetOpen ||
      s.configSheetOpen ||
      s.projectModalOpen ||
      s.authModalOpen
  );

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const [urlInput, setUrlInput] = useState<string>("");
  const [activeUrl, setActiveUrl] = useState<string>("");
  const [reloadNonce, setReloadNonce] = useState(0);

  const runningDetectedPorts = useMemo(() => {
    const portMap = new Map<number, { port: number; processId: string; label: string; isActiveProject: boolean }>();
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
    return Array.from(portMap.values()).sort((a, b) => {
      if (a.isActiveProject !== b.isActiveProject) return a.isActiveProject ? -1 : 1;
      return a.port - b.port;
    });
  }, [processes, activeProject]);

  const activePortsSet = useMemo(
    () => new Set(runningDetectedPorts.map((d) => String(d.port))),
    [runningDetectedPorts]
  );

  const isLocal = isLocalHost(window.location.hostname);
  const isCodespaces = isCodespacesHost(window.location.hostname);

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
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    if (/^:?\d{2,5}$/.test(trimmed)) {
      loadPort(trimmed);
      return;
    }
    const normalized =
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("/")
        ? trimmed
        : `http://${trimmed}`;
    setUrlInput(normalized);
    setActiveUrl(normalized);
    setReloadNonce((n) => n + 1);
  };

  const openLogsForCurrent = () => {
    const match = runningDetectedPorts.find(
      (d) => previewPort && String(d.port) === previewPort
    ) ?? runningDetectedPorts[0];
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
            placeholder={isCodespaces ? "Port (e.g. 5173) or URL" : "Port (e.g. 5173) or http://localhost:5173"}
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
            onClick={() => setReloadNonce((n) => n + 1)}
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
                key={`${item.processId}:${item.port}`}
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

        {/* Quick Actions: Open in New Tab & Process Logs / Send Errors */}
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
              {isCodespaces ? "Codespaces subdomain auto-mapping" : "Localhost preview mapping"}
            </span>
          )}
        </div>

        {isLocal && activeUrl && (
          <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-elevated/70 border border-line text-[10.5px] text-ink-muted leading-snug">
            <Info className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
            <span>
              If this container port isn&apos;t published on localhost yet, forward it or use{" "}
              <strong className="text-ink">Logs / Send Errors</strong> to inspect output.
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
