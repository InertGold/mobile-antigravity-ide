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
  RefreshCw,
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

function buildPreviewUrlForPort(port: string): string {
  const { protocol, hostname } = window.location;
  // Support GitHub Codespaces forwarded port subdomain pattern: <name>-8787.app.github.dev
  if (hostname.includes(".app.github.dev")) {
    const replaced = hostname.replace(/-\d+\.app\.github\.dev$/, `-${port}.app.github.dev`);
    return `${protocol}//${replaced}`;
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
  const [urlInput, setUrlInput] = useState<string>("");
  const [activeUrl, setActiveUrl] = useState<string>("");
  const [reloadNonce, setReloadNonce] = useState(0);

  const loadPort = (port: string) => {
    const target = buildPreviewUrlForPort(port);
    setUrlInput(target);
    setActiveUrl(target);
    setReloadNonce((n) => n + 1);
  };

  const applyUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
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

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* URL & Port Controls */}
      <div className="shrink-0 p-2.5 bg-surface border-b border-line space-y-2">
        <div className="flex items-center gap-1.5">
          <input
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") applyUrl();
            }}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="http://localhost:5173"
            className="flex-1 h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
          />
          <button
            type="button"
            onClick={applyUrl}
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
          {activeUrl && (
            <a
              href={activeUrl}
              target="_blank"
              rel="noreferrer"
              className="h-8 w-8 rounded-lg bg-elevated border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
              aria-label="Open preview in new tab"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {PRESET_PORTS.map((port) => (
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
      </div>

      {/* Sandboxed Preview Frame */}
      <div className="flex-1 min-h-0 bg-canvas relative">
        {activeUrl ? (
          <iframe
            key={`${activeUrl}:${reloadNonce}`}
            src={activeUrl}
            title="Live Preview"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            className="w-full h-full border-0 bg-white"
          />
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center px-6">
            <Globe className="w-8 h-8 text-ink-dim mb-2.5" />
            <p className="text-[13.5px] font-medium text-ink mb-1">Live Preview</p>
            <p className="text-[12px] text-ink-muted max-w-[260px]">
              Pick a dev server port above or enter a local URL to preview it inside the IDE.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
