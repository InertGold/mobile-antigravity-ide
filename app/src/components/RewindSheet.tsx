import { useEffect, useState } from "react";
import { AlertCircle, FileMinus2, FilePenLine, FilePlus2, RotateCcw, X } from "lucide-react";
import { fetchCheckpointPreview } from "../lib/api.ts";
import type { CheckpointPreviewResponse, CheckpointRecord } from "../types.ts";

interface RewindSheetProps {
  sessionId: string;
  checkpoint: CheckpointRecord;
  onClose: () => void;
  onConfirm: (checkpointId: string) => Promise<void>;
}

export function RewindSheet({ sessionId, checkpoint, onClose, onConfirm }: RewindSheetProps) {
  const [preview, setPreview] = useState<CheckpointPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rewinding, setRewinding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchCheckpointPreview(sessionId, checkpoint.checkpointId)
      .then((res) => {
        if (!cancelled) {
          setPreview(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load rewind preview.");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, checkpoint.checkpointId]);

  const handleConfirm = async () => {
    setRewinding(true);
    setError(null);
    try {
      await onConfirm(checkpoint.checkpointId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rewind failed.");
      setRewinding(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Rewind to checkpoint"
      data-testid="rewind-sheet"
    >
      <div className="w-full max-w-md rounded-t-2xl sm:rounded-2xl bg-surface border border-line-strong shadow-2xl overflow-hidden max-h-[82dvh] flex flex-col">
        <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <RotateCcw className="w-4 h-4 text-warn shrink-0" />
            <h2 className="text-[14.5px] font-semibold text-ink truncate">Rewind Workspace</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={rewinding}
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-hover disabled:opacity-40"
            aria-label="Close rewind sheet"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1 min-h-0">
          <div className="rounded-xl bg-canvas border border-line p-2.5">
            <div className="text-[10.5px] uppercase tracking-wide text-ink-dim mb-1">
              Restore state before turn
            </div>
            <p className="text-[12.5px] text-ink m-0 break-words">
              {checkpoint.promptPreview || "Turn checkpoint"}
            </p>
            <div className="text-[10.5px] font-mono text-ink-dim mt-1">
              {checkpoint.commitHash.slice(0, 8)} ·{" "}
              {new Date(checkpoint.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
          </div>

          {loading ? (
            <div className="py-6 text-center text-[12.5px] text-ink-muted">
              Computing file changes…
            </div>
          ) : error ? (
            <div className="rounded-xl bg-err/10 border border-err/30 px-3 py-2.5 flex items-start gap-2 text-[12px] text-err">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          ) : preview && preview.files.length === 0 ? (
            <div className="py-4 text-center text-[12.5px] text-ink-muted">
              No file changes detected since this checkpoint.
            </div>
          ) : preview ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[11.5px] text-ink-muted flex-wrap">
                {preview.summary.modify > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-warn/15 text-warn font-medium">
                    {preview.summary.modify} revert
                  </span>
                )}
                {preview.summary.restore > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-ok/15 text-ok font-medium">
                    {preview.summary.restore} restore
                  </span>
                )}
                {preview.summary.delete > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-err/15 text-err font-medium">
                    {preview.summary.delete} delete
                  </span>
                )}
              </div>

              <div className="rounded-xl bg-canvas border border-line divide-y divide-line max-h-52 overflow-y-auto">
                {preview.files.map((f) => (
                  <div
                    key={`${f.action}:${f.path}`}
                    className="px-3 py-2 flex items-center gap-2 text-[12px] font-mono"
                  >
                    {f.action === "modify" ? (
                      <FilePenLine className="w-3.5 h-3.5 text-warn shrink-0" />
                    ) : f.action === "restore" ? (
                      <FilePlus2 className="w-3.5 h-3.5 text-ok shrink-0" />
                    ) : (
                      <FileMinus2 className="w-3.5 h-3.5 text-err shrink-0" />
                    )}
                    <span className="truncate text-ink flex-1">{f.path}</span>
                    <span
                      className={`text-[10.5px] uppercase shrink-0 ${
                        f.action === "modify"
                          ? "text-warn"
                          : f.action === "restore"
                            ? "text-ok"
                            : "text-err"
                      }`}
                    >
                      {f.action === "modify" ? "revert" : f.action}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-ink-dim m-0">
                Your repository&apos;s own <code className="font-mono">.git/</code> history and ignored directories are never modified.
              </p>
            </div>
          ) : null}
        </div>

        <div className="px-4 py-3 border-t border-line bg-surface flex items-center justify-end gap-2 pb-safe shrink-0">
          <button
            type="button"
            disabled={rewinding}
            onClick={onClose}
            className="h-9 px-3.5 rounded-xl bg-elevated border border-line text-[12.5px] font-medium text-ink-muted hover:text-ink disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || rewinding}
            data-testid="confirm-rewind-btn"
            onClick={() => void handleConfirm()}
            className="h-9 px-4 rounded-xl bg-warn text-[#1f1600] text-[12.5px] font-semibold hover:brightness-110 disabled:opacity-40 flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {rewinding ? "Rewinding…" : "Confirm Rewind"}
          </button>
        </div>
      </div>
    </div>
  );
}
