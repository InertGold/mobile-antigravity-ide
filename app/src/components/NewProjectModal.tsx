import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { useIdeStore } from "../store/useIdeStore.ts";

export function NewProjectModal() {
  const open = useIdeStore((s) => s.projectModalOpen);
  const setOpen = useIdeStore((s) => s.setProjectModalOpen);
  const addProject = useIdeStore((s) => s.addProject);

  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Enter a project name.");
      return;
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed)) {
      setError("Use letters, numbers, '.', '_', or '-' starting with a letter or number.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await addProject(trimmed);
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create project.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label="New project"
    >
      <div className="w-full max-w-sm rounded-2xl bg-surface border border-line-strong shadow-2xl p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[15px] font-semibold text-ink">New Project</h2>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setError(null);
            }}
            className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-hover"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void onSubmit(e)} className="space-y-3">
          <div>
            <label htmlFor="new-project-name" className="block text-[12px] text-ink-muted mb-1.5">
              Folder name under Devbox projects
            </label>
            <input
              id="new-project-name"
              type="text"
              autoFocus
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="my-mobile-app"
              className="w-full h-10 px-3 rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none text-[13.5px] text-ink placeholder:text-ink-dim font-mono"
            />
            {error && <p className="mt-1.5 text-[11.5px] text-err">{error}</p>}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              className="h-9 px-3.5 rounded-xl bg-elevated border border-line text-[12.5px] font-medium text-ink-muted hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-9 px-4 rounded-xl bg-accent-dim hover:bg-accent text-white text-[12.5px] font-medium disabled:opacity-50"
            >
              {submitting ? "Creating..." : "Create"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
