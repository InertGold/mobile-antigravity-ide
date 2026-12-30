import type { ReactNode } from "react";
import { FileCode2, Globe } from "lucide-react";

interface SimpleMarkdownProps {
  text: string;
  projectName?: string | null;
  projectPath?: string | null;
  onOpenFile?: (relPath: string) => void;
  onPreviewPort?: (port: number, path?: string) => void;
}

const LOCAL_PREVIEW_URL_RE =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})(\/[^\s)\]]*)?$/i;

export function extractPreviewTarget(rawHref: string): { port: number; path: string } | null {
  const trimmed = rawHref.trim();
  const match = LOCAL_PREVIEW_URL_RE.exec(trimmed);
  if (!match?.[1]) return null;
  const port = Number.parseInt(match[1], 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 8787) {
    return null;
  }
  const rawPath = match[2] || "/";
  return {
    port,
    path: rawPath.startsWith("/") ? rawPath : `/${rawPath}`,
  };
}

const TABLE_SEP_CELL_RE = /^:?-{2,}:?$/;

type TableAlign = "left" | "center" | "right";

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(sepLine: string): TableAlign[] | null {
  if (!sepLine.includes("|")) return null;
  const cells = splitMarkdownTableRow(sepLine);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    const cleaned = cell.replace(/\s+/g, "");
    if (!TABLE_SEP_CELL_RE.test(cleaned)) return null;
    if (cleaned.startsWith(":") && cleaned.endsWith(":")) aligns.push("center");
    else if (cleaned.endsWith(":")) aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

type MarkdownBlock =
  | { kind: "line"; line: string }
  | { kind: "spacer" }
  | { kind: "table"; headers: string[]; aligns: TableAlign[]; rows: string[][] };

function parseTextBlocks(part: string): MarkdownBlock[] {
  const lines = part.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (line.includes("|") && typeof next === "string") {
      const aligns = parseTableAlignments(next);
      const headers = aligns ? splitMarkdownTableRow(line) : null;
      if (aligns && headers && headers.length === aligns.length) {
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i]!;
          if (!rowLine.trim() || !rowLine.includes("|")) break;
          const rawCells = splitMarkdownTableRow(rowLine);
          while (rawCells.length < headers.length) rawCells.push("");
          rows.push(rawCells.slice(0, headers.length));
          i += 1;
        }
        blocks.push({ kind: "table", headers, aligns, rows });
        continue;
      }
    }

    if (!line.trim()) {
      blocks.push({ kind: "spacer" });
    } else {
      blocks.push({ kind: "line", line });
    }
    i += 1;
  }

  return blocks;
}

/**
 * Resolves a file:/// markdown link to a project-relative path when it points inside
 * the active Devbox project (stripping optional #L10 or #L10-L20 line fragments).
 */
function resolveProjectFileLink(
  rawHref: string,
  projectName?: string | null,
  projectPath?: string | null
): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed.toLowerCase().startsWith("file://")) return null;

  let cleanPath = trimmed.slice("file://".length);
  const hashIdx = cleanPath.indexOf("#");
  if (hashIdx >= 0) cleanPath = cleanPath.slice(0, hashIdx);
  const queryIdx = cleanPath.indexOf("?");
  if (queryIdx >= 0) cleanPath = cleanPath.slice(0, queryIdx);

  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    // Keep original if percent-encoding is malformed
  }

  cleanPath = cleanPath.replace(/\\/g, "/");
  if (cleanPath.includes("..")) return null;

  if (projectPath) {
    const normRoot = projectPath.replace(/\\/g, "/").replace(/\/+$/, "");
    if (cleanPath.startsWith(`${normRoot}/`)) {
      return cleanPath.slice(normRoot.length + 1);
    }
  }

  if (projectName) {
    const marker = `/home/vscode/projects/${projectName}/`;
    const idx = cleanPath.indexOf(marker);
    if (idx >= 0) {
      return cleanPath.slice(idx + marker.length);
    }
  }

  const genericMatch = /\/home\/vscode\/projects\/[^/]+\/(.+)$/.exec(cleanPath);
  if (genericMatch?.[1]) {
    return genericMatch[1];
  }

  return null;
}

/**
 * Ultra-lightweight safe Markdown renderer for assistant messages.
 * Handles fenced code blocks, clickable file:// chips, 1-tap Preview :<port> chips for
 * localhost/127.0.0.1/0.0.0.0 URLs, inline code (no mid-word splits), bold, and line breaks
 * without pulling in heavy parsing dependencies.
 */
export function SimpleMarkdown({
  text,
  projectName,
  projectPath,
  onOpenFile,
  onPreviewPort,
}: SimpleMarkdownProps) {
  const parts = text.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2 text-[13.5px] leading-relaxed text-ink break-words">
      {parts.map((part, idx) => {
        if (part.startsWith("```") && part.endsWith("```")) {
          const inner = part.slice(3, -3);
          const firstNewline = inner.indexOf("\n");
          const lang = firstNewline >= 0 ? inner.slice(0, firstNewline).trim() : "";
          const code = firstNewline >= 0 ? inner.slice(firstNewline + 1) : inner;
          return (
            <div
              key={idx}
              className="rounded-lg bg-canvas border border-line overflow-hidden my-1.5"
            >
              {lang && (
                <div className="px-2.5 py-1 border-b border-line text-[10.5px] text-ink-dim font-mono">
                  {lang}
                </div>
              )}
              <pre className="p-2.5 overflow-x-auto text-[12px] leading-snug font-mono text-ink m-0">
                <code>{code.replace(/\n$/, "")}</code>
              </pre>
            </div>
          );
        }

        if (!part.trim()) return null;

        const blocks = parseTextBlocks(part);
        return (
          <div key={idx} className="space-y-1">
            {blocks.map((block, bIdx) => {
              if (block.kind === "spacer") {
                return <div key={bIdx} className="h-1" />;
              }
              if (block.kind === "table") {
                return (
                  <div
                    key={bIdx}
                    data-testid="markdown-table-wrap"
                    className="my-2 w-full overflow-x-auto rounded-lg border border-[#233046] bg-[#0b101b]"
                  >
                    <table className="w-full border-collapse text-[12px] leading-snug text-left">
                      <thead className="bg-[#121926] border-b border-[#233046]">
                        <tr>
                          {block.headers.map((head, cIdx) => {
                            const align = block.aligns[cIdx] ?? "left";
                            return (
                              <th
                                key={cIdx}
                                className={`px-2.5 py-2 font-semibold text-[#eef2f8] whitespace-nowrap ${
                                  align === "center"
                                    ? "text-center"
                                    : align === "right"
                                      ? "text-right"
                                      : "text-left"
                                }`}
                              >
                                {renderInline(head, projectName, projectPath, onOpenFile, onPreviewPort)}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1d283b]">
                        {block.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-[#121926]/55">
                            {row.map((cell, cIdx) => {
                              const align = block.aligns[cIdx] ?? "left";
                              return (
                                <td
                                  key={cIdx}
                                  className={`px-2.5 py-2 text-[#d6e0f0] align-top ${
                                    align === "center"
                                      ? "text-center"
                                      : align === "right"
                                        ? "text-right"
                                        : "text-left"
                                  }`}
                                >
                                  {renderInline(cell, projectName, projectPath, onOpenFile, onPreviewPort)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }
              return (
                <p key={bIdx} className="m-0">
                  {renderInline(block.line, projectName, projectPath, onOpenFile, onPreviewPort)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function PreviewPortButton({
  port,
  path,
  onPreviewPort,
}: {
  port: number;
  path: string;
  onPreviewPort: (port: number, path?: string) => void;
}) {
  const normalizedPath = path && path.trim() ? (path.trim().startsWith("/") ? path.trim() : `/${path.trim()}`) : "/";
  const displaySuffix = normalizedPath === "/" ? "" : normalizedPath;
  const label = `Preview :${port}${displaySuffix}`;
  return (
    <button
      type="button"
      data-testid="markdown-preview-port-chip"
      data-preview-port={String(port)}
      data-preview-path={normalizedPath}
      onClick={() => onPreviewPort(port, normalizedPath)}
      className="inline-flex items-center gap-1 px-2 py-0.5 mx-0.5 rounded-md bg-ok/15 border border-ok/40 text-[12px] font-mono text-ok hover:bg-ok/25 active:bg-ok/30 align-baseline whitespace-nowrap max-w-[240px]"
      title={`Open /preview/${port}${normalizedPath} in Preview tab`}
    >
      <Globe className="w-3 h-3 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function renderInline(
  line: string,
  projectName?: string | null,
  projectPath?: string | null,
  onOpenFile?: (relPath: string) => void,
  onPreviewPort?: (port: number, path?: string) => void
): ReactNode[] {
  const tokenRe =
    /(\[[^\]]+\]\([^)\s]+\)|`[^`]+`|\*\*[^*]+\*\*|https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}(?:\/[^\s)\],;!?]*)?)/gi;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<span key={`t-${keyIdx++}`}>{line.slice(lastIndex, match.index)}</span>);
    }

    const tok = match[0];
    if (tok.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      if (linkMatch) {
        const label = linkMatch[1] ?? "";
        const href = linkMatch[2] ?? "";
        const target = extractPreviewTarget(href);
        if (target !== null && onPreviewPort) {
          nodes.push(
            <PreviewPortButton
              key={`p-${keyIdx++}`}
              port={target.port}
              path={target.path}
              onPreviewPort={onPreviewPort}
            />
          );
          lastIndex = tokenRe.lastIndex;
          continue;
        }
        const relPath = resolveProjectFileLink(href, projectName, projectPath);
        if (relPath && onOpenFile) {
          nodes.push(
            <button
              key={`f-${keyIdx++}`}
              type="button"
              data-testid="markdown-file-chip"
              data-file-path={relPath}
              onClick={() => onOpenFile(relPath)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded-md bg-accent/15 border border-accent/35 text-[12px] font-mono text-accent hover:bg-accent/25 active:bg-accent/30 align-baseline max-w-full whitespace-nowrap"
              title={`Open ${relPath} in Code tab`}
            >
              <FileCode2 className="w-3 h-3 shrink-0" />
              <span className="truncate max-w-[220px]">{label}</span>
            </button>
          );
          lastIndex = tokenRe.lastIndex;
          continue;
        }
      }
      nodes.push(<span key={`l-${keyIdx++}`}>{tok}</span>);
    } else if (/^https?:\/\//i.test(tok)) {
      const cleanUrl = tok.replace(/[.,;:]+$/, "");
      const trailing = tok.slice(cleanUrl.length);
      const target = extractPreviewTarget(cleanUrl);
      if (target !== null && onPreviewPort) {
        nodes.push(
          <PreviewPortButton
            key={`u-${keyIdx++}`}
            port={target.port}
            path={target.path}
            onPreviewPort={onPreviewPort}
          />
        );
        if (trailing) {
          nodes.push(<span key={`ut-${keyIdx++}`}>{trailing}</span>);
        }
      } else {
        nodes.push(<span key={`ur-${keyIdx++}`}>{tok}</span>);
      }
    } else if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      const codeText = tok.slice(1, -1);
      const target = extractPreviewTarget(codeText);
      if (target !== null && onPreviewPort) {
        nodes.push(
          <PreviewPortButton
            key={`cp-${keyIdx++}`}
            port={target.port}
            path={target.path}
            onPreviewPort={onPreviewPort}
          />
        );
      } else {
        // Keep short identifiers unbroken (e.g. ReferenceError) while still preventing overflow on huge strings
        const wrapClass =
          codeText.length > 42 ? "whitespace-normal break-words" : "whitespace-nowrap";
        nodes.push(
          <code
            key={`c-${keyIdx++}`}
            className={`px-1.5 py-0.5 rounded bg-elevated border border-line text-[12px] font-mono text-accent ${wrapClass}`}
          >
            {codeText}
          </code>
        );
      }
    } else if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      nodes.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-ink">
          {tok.slice(2, -2)}
        </strong>
      );
    } else {
      nodes.push(<span key={`x-${keyIdx++}`}>{tok}</span>);
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < line.length) {
    nodes.push(<span key={`e-${keyIdx++}`}>{line.slice(lastIndex)}</span>);
  }

  return nodes;
}
