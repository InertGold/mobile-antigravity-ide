import type { ReactNode } from "react";
import { FileCode2 } from "lucide-react";

interface SimpleMarkdownProps {
  text: string;
  projectName?: string | null;
  projectPath?: string | null;
  onOpenFile?: (relPath: string) => void;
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
 * Handles fenced code blocks, clickable file:// chips, inline code (no mid-word splits),
 * bold, and line breaks without pulling in heavy parsing dependencies.
 */
export function SimpleMarkdown({
  text,
  projectName,
  projectPath,
  onOpenFile,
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

        const lines = part.split("\n");
        return (
          <div key={idx} className="space-y-1">
            {lines.map((line, lineIdx) => {
              if (!line.trim()) {
                return <div key={lineIdx} className="h-1" />;
              }
              return (
                <p key={lineIdx} className="m-0">
                  {renderInline(line, projectName, projectPath, onOpenFile)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function renderInline(
  line: string,
  projectName?: string | null,
  projectPath?: string | null,
  onOpenFile?: (relPath: string) => void
): ReactNode[] {
  const tokenRe = /(\[[^\]]+\]\([^)\s]+\)|`[^`]+`|\*\*[^*]+\*\*)/g;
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
    } else if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      const codeText = tok.slice(1, -1);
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
