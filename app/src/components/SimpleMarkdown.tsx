import type { ReactNode } from "react";

/**
 * Ultra-lightweight safe Markdown renderer for assistant messages.
 * Handles fenced code blocks, inline code, bold, and line breaks without
 * pulling in heavy parsing dependencies.
 */
export function SimpleMarkdown({ text }: { text: string }) {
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
              return <p key={lineIdx} className="m-0">{renderInline(line)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
}

function renderInline(line: string): ReactNode[] {
  const tokens = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-elevated border border-line text-[12px] font-mono text-accent break-all"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    return <span key={i}>{tok}</span>;
  });
}
