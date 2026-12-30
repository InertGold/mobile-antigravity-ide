import { useEffect, useState } from "react";
import { AlertTriangle, Download, Trash2, X } from "lucide-react";
import { getProjectArchiveUrl } from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";

export function DeleteProjectModal() {
  const target = useIdeStore((s) => s.deleteProjectTarget);
  const setTarget = useIdeStore((s) => s.setDeleteProjectTarget);
  const deleteProject = useIdeStore((s) => s.deleteProject);

  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setConfirmText("");
    setDeleting(false);
  }, [target?.id]);

  if (!target) return null;

  const canDelete = confirmText.trim() === target.name && !deleting;

  const handleDelete = async () => {
    if (!canDelete) return;
    setDeleting(true);
    try {
      await deleteProject(target);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-3"
      data-testid="delete-project-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) setTarget(null);
      }}
    >
      <div className="w-full max-w-sm rounded-2xl bg-surface border border-err/40 shadow-2xl overflow-hidden pb-safe">
        <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2 bg-err/10">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-err shrink-0" />
            <h2 className="text-[14px] font-semibold text-ink truncate">Delete Project</h2>
          </div>
          <button
            type="button"
            disabled={deleting}
            onClick={() => setTarget(null)}
            className="h-7 w-7 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
            aria-label="Close delete project dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <p className="text-[12.5px] text-ink-muted leading-relaxed">
            This permanently deletes <code className="font-mono text-ink">{target.name}</code>,
            stops its dev servers, and removes its shadow-Git checkpoints and session history.
          </p>

          <a
            href={getProjectArchiveUrl(target.name)}
            download={`${target.name}.tar.gz`}
            data-testid="delete-modal-archive-link"
            className="w-full h-9 px-3 rounded-xl bg-elevated border border-line hover:border-accent/50 text-[12px] font-medium text-accent flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            Download Backup Archive (.tar.gz)
          </a>

          <div className="space-y-1.5">
            <label className="block text-[11.5px] text-ink-muted">
              Type <code className="font-mono text-ink">{target.name}</code> to confirm
            </label>
            <input
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-testid="delete-project-confirm-input"
              placeholder={target.name}
              className="w-full h-9 px-3 rounded-lg bg-canvas border border-line focus:border-err focus:outline-none text-[12.5px] font-mono text-ink placeholder:text-ink-dim"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setTarget(null)}
              className="h-9 px-3.5 rounded-lg bg-canvas border border-line text-[12px] font-medium text-ink"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canDelete}
              onClick={() => void handleDelete()}
              data-testid="delete-project-confirm-btn"
              className="h-9 px-3.5 rounded-lg bg-err text-[#1e0505] text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {deleting ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
