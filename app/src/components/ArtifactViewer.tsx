import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Code2,
  FileText,
  GitBranch,
  RefreshCw,
  X,
} from "lucide-react";
import { fetchArtifactContent, fetchArtifacts } from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type { ArtifactContentResponse, ArtifactRecord } from "../types.ts";

export function ArtifactViewer() {
  const open = useIdeStore((s) => s.artifactsOpen);
  const setOpen = useIdeStore((s) => s.setArtifactsOpen);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const openFile = useIdeStore((s) => s.openFile);
  const showToast = useIdeStore((s) => s.showToast);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selected, setSelected] = useState<ArtifactContentResponse | null>(null);
  const [loadingContent, setLoadingContent] = useState(false);

  const loadList = useCallback(async () => {
    if (!activeProject) {
      setArtifacts([]);
      return;
    }
    setLoadingList(true);
    try {
      const list = await fetchArtifacts(activeProject.name);
      setArtifacts(list);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to load artifacts");
    } finally {
      setLoadingList(false);
    }
  }, [activeProject, showToast]);

  useEffect(() => {
    if (open) {
      setSelected(null);
      void loadList();
    }
  }, [open, loadList]);

  const openArtifact = async (item: ArtifactRecord) => {
    if (!activeProject) return;
    setLoadingContent(true);
    try {
      const res = await fetchArtifactContent(activeProject.name, item.path);
      setSelected(res);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to read artifact");
    } finally {
      setLoadingContent(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex flex-col justify-end"
      data-testid="artifacts-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="w-full h-[88dvh] bg-surface border-t border-line-strong rounded-t-2xl flex flex-col overflow-hidden pb-safe shadow-2xl"
        data-testid="artifacts-sheet"
      >
        {/* Header */}
        <div className="shrink-0 px-3.5 py-2.5 border-b border-line flex items-center justify-between gap-2 bg-elevated/60">
          <div className="flex items-center gap-2 min-w-0">
            {selected ? (
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="h-7 w-7 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
                aria-label="Back to artifacts list"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            ) : (
              <FileText className="w-4 h-4 text-accent shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-ink truncate">
                {selected ? selected.name : "Artifacts & Docs"}
              </div>
              <div className="text-[10.5px] text-ink-muted font-mono truncate">
                {selected ? selected.path : activeProject?.name ?? "No project"}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {selected ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void openFile(selected.path, true);
                }}
                className="h-8 px-2.5 rounded-lg bg-canvas border border-line text-[11px] font-medium text-accent flex items-center gap-1"
              >
                <Code2 className="w-3.5 h-3.5" />
                Code
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void loadList()}
                className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center"
                aria-label="Refresh artifacts"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? "animate-spin" : ""}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              data-testid="artifacts-sheet-close"
              className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center"
              aria-label="Close artifacts drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3">
          {loadingContent ? (
            <div className="h-full flex items-center justify-center text-[12.5px] text-ink-muted">
              Loading artifact…
            </div>
          ) : selected ? (
            <div data-testid="artifact-content-view">
              {selected.kind === "mermaid" ? (
                <MermaidBlock code={selected.content} />
              ) : (
                <ArtifactMarkdown content={selected.content} />
              )}
            </div>
          ) : artifacts.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
              <FileText className="w-7 h-7 text-ink-dim mb-2.5" />
              <p className="text-[13.5px] font-medium text-ink mb-1">
                {loadingList ? "Scanning project…" : "No artifacts found"}
              </p>
              <p className="text-[12px] text-ink-muted max-w-[260px]">
                Markdown and Mermaid files under <code className="font-mono">.agent/artifacts/</code>,{" "}
                <code className="font-mono">docs/</code>, or the project root appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {artifacts.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  data-testid="artifact-row"
                  data-artifact-path={item.path}
                  onClick={() => void openArtifact(item)}
                  className="w-full text-left rounded-xl bg-elevated border border-line hover:border-accent/50 px-3 py-2.5 flex items-center justify-between gap-2 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.kind === "mermaid" ? (
                      <GitBranch className="w-4 h-4 text-ok shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-accent shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-ink truncate">
                        {item.name}
                      </div>
                      <div className="text-[10.5px] font-mono text-ink-dim truncate">
                        {item.path}
                      </div>
                    </div>
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-canvas border border-line text-[9.5px] font-mono text-ink-muted uppercase shrink-0">
                    {item.kind === "mermaid" ? "diagram" : item.source}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- Safe Zero-Dependency Markdown Renderer ----------

function ArtifactMarkdown({ content }: { content: string }) {
  const parts = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed text-ink break-words">
      {parts.map((part, idx) => {
        if (part.startsWith("```") && part.endsWith("```")) {
          const inner = part.slice(3, -3);
          const firstNl = inner.indexOf("\n");
          const lang = firstNl >= 0 ? inner.slice(0, firstNl).trim().toLowerCase() : "";
          const code = (firstNl >= 0 ? inner.slice(firstNl + 1) : inner).replace(/\n$/, "");
          if (lang === "mermaid") {
            return <MermaidBlock key={idx} code={code} />;
          }
          return (
            <div
              key={idx}
              className="rounded-xl bg-canvas border border-line overflow-hidden"
            >
              {lang && (
                <div className="px-2.5 py-1 border-b border-line text-[10px] text-ink-dim font-mono uppercase">
                  {lang}
                </div>
              )}
              <pre className="p-2.5 overflow-x-auto text-[11.5px] leading-snug font-mono text-ink m-0">
                <code>{code}</code>
              </pre>
            </div>
          );
        }

        const lines = part.split(/\r?\n/);
        const blocks: ReactNode[] = [];
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          const trimmed = line.trim();
          if (!trimmed) continue;

          if (/^---+$/.test(trimmed)) {
            blocks.push(<hr key={i} className="border-line my-2" />);
          } else if (trimmed.startsWith("### ")) {
            blocks.push(
              <h3 key={i} className="text-[13.5px] font-semibold text-ink pt-1.5">
                {renderInlineText(trimmed.slice(4))}
              </h3>
            );
          } else if (trimmed.startsWith("## ")) {
            blocks.push(
              <h2 key={i} className="text-[15px] font-semibold text-ink pt-2 border-b border-line/70 pb-1">
                {renderInlineText(trimmed.slice(3))}
              </h2>
            );
          } else if (trimmed.startsWith("# ")) {
            blocks.push(
              <h1 key={i} className="text-[17px] font-bold text-ink pt-1">
                {renderInlineText(trimmed.slice(2))}
              </h1>
            );
          } else if (trimmed.startsWith("> ")) {
            blocks.push(
              <blockquote
                key={i}
                className="border-l-2 border-accent/60 pl-3 py-0.5 text-ink-muted italic m-0"
              >
                {renderInlineText(trimmed.slice(2))}
              </blockquote>
            );
          } else if (/^[-*]\s+/.test(trimmed)) {
            blocks.push(
              <div key={i} className="flex items-start gap-2 pl-1">
                <span className="text-accent mt-[1px]">•</span>
                <span className="flex-1">{renderInlineText(trimmed.replace(/^[-*]\s+/, ""))}</span>
              </div>
            );
          } else {
            blocks.push(
              <p key={i} className="m-0">
                {renderInlineText(trimmed)}
              </p>
            );
          }
        }
        return (
          <div key={idx} className="space-y-1.5">
            {blocks}
          </div>
        );
      })}
    </div>
  );
}

function renderInlineText(text: string): ReactNode[] {
  const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  const nodes: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let k = 0;

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(<span key={`t-${k++}`}>{text.slice(last, match.index)}</span>);
    }
    const tok = match[0];
    if (tok.startsWith("`")) {
      nodes.push(
        <code
          key={`c-${k++}`}
          className="px-1.5 py-0.5 rounded bg-elevated border border-line text-[11.5px] font-mono text-accent"
        >
          {tok.slice(1, -1)}
        </code>
      );
    } else if (tok.startsWith("**")) {
      nodes.push(
        <strong key={`b-${k++}`} className="font-semibold text-ink">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    last = re.lastIndex;
  }

  if (last < text.length) {
    nodes.push(<span key={`e-${k++}`}>{text.slice(last)}</span>);
  }
  return nodes;
}

// ---------- Lightweight XSS-Safe Mermaid SVG Renderer ----------

interface FlowNode {
  id: string;
  label: string;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
}

function parseFlowchart(code: string): { direction: "LR" | "TD"; nodes: FlowNode[]; edges: FlowEdge[] } | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("%%"));
  if (lines.length === 0) return null;

  const header = /^(?:flowchart|graph)\s+(LR|RL|TD|TB)/i.exec(lines[0]!);
  if (!header) return null;
  const direction: "LR" | "TD" = /LR|RL/i.test(header[1] ?? "") ? "LR" : "TD";

  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const registerNode = (token: string): string => {
    const clean = token.trim();
    const shapeMatch = /^([A-Za-z0-9_-]+)\s*(?:\["?([^\]"]*)"?\]|\("?([^)"]*)"?\)|\{"?([^}"]*)"?\})/.exec(clean);
    if (shapeMatch) {
      const id = shapeMatch[1]!;
      const label = (shapeMatch[2] ?? shapeMatch[3] ?? shapeMatch[4] ?? id).trim();
      nodeMap.set(id, { id, label: label || id });
      return id;
    }
    const bare = /^([A-Za-z0-9_-]+)/.exec(clean);
    const id = bare ? bare[1]! : clean;
    if (!nodeMap.has(id)) {
      nodeMap.set(id, { id, label: id });
    }
    return id;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    const edgeMatch = /^(.+?)\s*(?:--+>|==+>|\.-+>|-->)\s*(?:\|([^|]+)\|\s*)?(.+)$/.exec(line);
    if (edgeMatch) {
      const from = registerNode(edgeMatch[1]!);
      const label = edgeMatch[2]?.trim();
      const to = registerNode(edgeMatch[3]!);
      edges.push({ from, to, ...(label ? { label } : {}) });
    } else if (/^[A-Za-z0-9_-]+\s*[\[\(\{]/.test(line)) {
      registerNode(line);
    }
  }

  const nodes = Array.from(nodeMap.values());
  if (nodes.length === 0) return null;
  return { direction, nodes, edges };
}

function parseSequence(code: string): { participants: string[]; messages: Array<{ from: string; to: string; text: string }> } | null {
  const lines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("%%"));
  if (!/^sequenceDiagram\b/i.test(lines[0] ?? "")) return null;

  const participants: string[] = [];
  const ensureParticipant = (p: string) => {
    const clean = p.trim();
    if (clean && !participants.includes(clean)) participants.push(clean);
  };
  const messages: Array<{ from: string; to: string; text: string }> = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    const pMatch = /^participant\s+(.+)$/i.exec(line);
    if (pMatch) {
      ensureParticipant(pMatch[1]!.split(/\s+as\s+/i)[0] ?? pMatch[1]!);
      continue;
    }
    const mMatch = /^([A-Za-z0-9_.-]+)\s*-+>>?\+?\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (mMatch) {
      ensureParticipant(mMatch[1]!);
      ensureParticipant(mMatch[2]!);
      messages.push({ from: mMatch[1]!, to: mMatch[2]!, text: mMatch[3] ?? "" });
    }
  }

  if (participants.length === 0) return null;
  return { participants, messages };
}

function MermaidBlock({ code }: { code: string }) {
  const [showSource, setShowSource] = useState(false);
  const flow = parseFlowchart(code);
  const seq = !flow ? parseSequence(code) : null;
  const hasDiagram = Boolean(flow || seq);

  return (
    <div
      data-testid="mermaid-diagram-block"
      className="rounded-xl bg-canvas border border-line overflow-hidden my-1.5"
    >
      <div className="px-2.5 py-1.5 border-b border-line flex items-center justify-between gap-2 bg-elevated/50">
        <span className="text-[10px] font-mono text-ok uppercase flex items-center gap-1">
          <GitBranch className="w-3 h-3" />
          Mermaid
        </span>
        {hasDiagram && (
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="text-[10px] font-medium text-accent hover:underline"
          >
            {showSource ? "Diagram" : "Source"}
          </button>
        )}
      </div>

      {!showSource && flow ? (
        <FlowchartSvg flow={flow} />
      ) : !showSource && seq ? (
        <SequenceSvg seq={seq} />
      ) : (
        <pre className="p-2.5 overflow-x-auto text-[11.5px] leading-snug font-mono text-ink m-0">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

function FlowchartSvg({
  flow,
}: {
  flow: { direction: "LR" | "TD"; nodes: FlowNode[]; edges: FlowEdge[] };
}) {
  const nodeW = 148;
  const nodeH = 42;
  const gap = 36;
  const pad = 18;

  const positions = new Map<string, { x: number; y: number }>();
  flow.nodes.forEach((n, idx) => {
    const x = flow.direction === "LR" ? pad + idx * (nodeW + gap) : pad + 40;
    const y = flow.direction === "LR" ? pad + 12 : pad + idx * (nodeH + gap);
    positions.set(n.id, { x, y });
  });

  const width =
    flow.direction === "LR"
      ? pad * 2 + flow.nodes.length * nodeW + Math.max(0, flow.nodes.length - 1) * gap
      : pad * 2 + nodeW + 80;
  const height =
    flow.direction === "LR"
      ? pad * 2 + nodeH + 24
      : pad * 2 + flow.nodes.length * nodeH + Math.max(0, flow.nodes.length - 1) * gap;

  return (
    <div className="overflow-x-auto p-2 bg-canvas">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Mermaid flowchart diagram"
        data-testid="mermaid-svg"
        className="block mx-auto"
      >
        <defs>
          <marker
            id="agy-arrow"
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path d="M0,0 L8,4 L0,8 Z" fill="#60a5fa" />
          </marker>
        </defs>
        {flow.edges.map((edge, idx) => {
          const a = positions.get(edge.from);
          const b = positions.get(edge.to);
          if (!a || !b) return null;
          const x1 = flow.direction === "LR" ? a.x + nodeW : a.x + nodeW / 2;
          const y1 = flow.direction === "LR" ? a.y + nodeH / 2 : a.y + nodeH;
          const x2 = flow.direction === "LR" ? b.x - 2 : b.x + nodeW / 2;
          const y2 = flow.direction === "LR" ? b.y + nodeH / 2 : b.y - 2;
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2;
          return (
            <g key={idx}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#60a5fa"
                strokeWidth="1.6"
                markerEnd="url(#agy-arrow)"
              />
              {edge.label && (
                <text
                  x={mx}
                  y={my - 4}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#91a0b3"
                  fontFamily="ui-monospace, monospace"
                >
                  {edge.label.slice(0, 20)}
                </text>
              )}
            </g>
          );
        })}
        {flow.nodes.map((node) => {
          const p = positions.get(node.id)!;
          const shortLabel =
            node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label;
          return (
            <g key={node.id}>
              <rect
                x={p.x}
                y={p.y}
                width={nodeW}
                height={nodeH}
                rx="9"
                fill="#1c2430"
                stroke="#394659"
                strokeWidth="1.4"
              />
              <text
                x={p.x + nodeW / 2}
                y={p.y + nodeH / 2 + 4}
                textAnchor="middle"
                fontSize="11.5"
                fill="#e8edf4"
                fontFamily="system-ui, sans-serif"
              >
                {shortLabel}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function SequenceSvg({
  seq,
}: {
  seq: { participants: string[]; messages: Array<{ from: string; to: string; text: string }> };
}) {
  const colW = 112;
  const headerH = 34;
  const rowH = 34;
  const pad = 16;
  const width = pad * 2 + Math.max(2, seq.participants.length) * colW;
  const height = pad * 2 + headerH + Math.max(1, seq.messages.length) * rowH + 10;

  const colX = (name: string) => {
    const idx = Math.max(0, seq.participants.indexOf(name));
    return pad + idx * colW + colW / 2;
  };

  return (
    <div className="overflow-x-auto p-2 bg-canvas">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Mermaid sequence diagram"
        data-testid="mermaid-svg"
        className="block mx-auto"
      >
        <defs>
          <marker id="agy-seq-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M0,0 L7,3.5 L0,7 Z" fill="#34d399" />
          </marker>
        </defs>
        {seq.participants.map((p) => {
          const cx = colX(p);
          return (
            <g key={p}>
              <rect x={cx - 46} y={pad} width="92" height="28" rx="6" fill="#1c2430" stroke="#394659" />
              <text x={cx} y={pad + 18} textAnchor="middle" fontSize="11" fill="#e8edf4">
                {p.slice(0, 14)}
              </text>
              <line
                x1={cx}
                y1={pad + 28}
                x2={cx}
                y2={height - pad}
                stroke="#2a3442"
                strokeDasharray="4 4"
              />
            </g>
          );
        })}
        {seq.messages.map((m, idx) => {
          const x1 = colX(m.from);
          const x2 = colX(m.to);
          const y = pad + headerH + idx * rowH + 18;
          return (
            <g key={idx}>
              <line
                x1={x1}
                y1={y}
                x2={x2}
                y2={y}
                stroke="#34d399"
                strokeWidth="1.4"
                markerEnd="url(#agy-seq-arrow)"
              />
              <text
                x={(x1 + x2) / 2}
                y={y - 5}
                textAnchor="middle"
                fontSize="10"
                fill="#91a0b3"
                fontFamily="ui-monospace, monospace"
              >
                {m.text.slice(0, 26)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
