import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, lineNumbers } from "@codemirror/view";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  Code2,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { fetchGitDiff } from "../lib/api.ts";
import { loadLanguageExtension } from "../lib/lang.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type { GitDiffResponse, GitFileStatus } from "../types.ts";

function isSensitiveClientPath(relPath: string): boolean {
  const base = relPath.split("/").pop() ?? relPath;
  const lower = base.toLowerCase();
  if (lower === ".env.example" || lower === ".env.sample" || lower === ".env.template") {
    return false;
  }
  return (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower.endsWith(".key") ||
    lower.endsWith(".pem") ||
    lower === "id_rsa" ||
    lower === "id_ed25519" ||
    lower === "id_ecdsa" ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx")
  );
}

export function GitSheet() {
  const open = useIdeStore((s) => s.gitSheetOpen);
  const setOpen = useIdeStore((s) => s.setGitSheetOpen);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const gitStatus = useIdeStore((s) => s.gitStatus);
  const gitLoading = useIdeStore((s) => s.gitLoading);
  const refreshGitStatus = useIdeStore((s) => s.refreshGitStatus);
  const initializeGit = useIdeStore((s) => s.initializeGit);
  const stageGit = useIdeStore((s) => s.stageGit);
  const commitGit = useIdeStore((s) => s.commitGit);
  const switchOrCreateGitBranch = useIdeStore((s) => s.switchOrCreateGitBranch);
  const pushGit = useIdeStore((s) => s.pushGit);
  const pullGit = useIdeStore((s) => s.pullGit);
  const openFile = useIdeStore((s) => s.openFile);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const [commitMsg, setCommitMsg] = useState("");
  const [branchSheetOpen, setBranchSheetOpen] = useState(false);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [pendingSensitiveStage, setPendingSensitiveStage] = useState<{
    paths?: string[];
    all?: boolean;
    sensitiveFiles: string[];
  } | null>(null);

  const [diffTarget, setDiffTarget] = useState<{ path: string; staged: boolean } | null>(null);
  const [diffData, setDiffData] = useState<GitDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setDiffTarget(null);
      setDiffData(null);
      setDiffError(null);
      setRemoteError(null);
      setPendingSensitiveStage(null);
      setBranchSheetOpen(false);
      setNewBranchOpen(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !diffTarget || !activeProject) return;
    let cancelled = false;
    setDiffLoading(true);
    setDiffError(null);
    fetchGitDiff(activeProject.name, diffTarget.path, diffTarget.staged)
      .then((res) => {
        if (!cancelled) {
          setDiffData(res);
          setDiffLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDiffError(err instanceof Error ? err.message : "Failed to load diff");
          setDiffLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, diffTarget, activeProject]);

  if (!open || !activeProject) return null;

  const unstagedAndUntracked: GitFileStatus[] = [
    ...(gitStatus?.unstaged ?? []),
    ...(gitStatus?.untracked ?? []),
  ];

  const requestStage = (input: { paths?: string[]; all?: boolean }) => {
    const candidates = input.all
      ? unstagedAndUntracked.map((f) => f.path)
      : input.paths ?? [];
    const sensitiveFiles = candidates.filter(
      (p) =>
        isSensitiveClientPath(p) ||
        unstagedAndUntracked.some((f) => f.path === p && f.sensitive)
    );
    if (sensitiveFiles.length > 0) {
      setPendingSensitiveStage({ ...input, sensitiveFiles });
      return;
    }
    void stageGit({ ...input, action: "stage" });
  };

  const handleCommit = async () => {
    const trimmed = commitMsg.trim();
    if (!trimmed) return;
    const ok = await commitGit(trimmed);
    if (ok) {
      setCommitMsg("");
      setRemoteError(null);
    }
  };

  const handleBranchCreate = async () => {
    const trimmed = newBranchName.trim();
    if (!trimmed) return;
    const ok = await switchOrCreateGitBranch(trimmed, true);
    if (ok) {
      setNewBranchName("");
      setNewBranchOpen(false);
    }
  };

  const handleRemote = async (kind: "push" | "pull") => {
    setRemoteError(null);
    const res = kind === "push" ? await pushGit() : await pullGit();
    if (!res.ok && res.error) {
      setRemoteError(res.error);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Git control"
      data-testid="git-sheet"
    >
      <div className="w-full max-w-md h-[84dvh] max-h-[680px] rounded-t-2xl sm:rounded-2xl bg-surface border border-line-strong shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-3.5 py-2.5 border-b border-line flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {diffTarget ? (
              <button
                type="button"
                onClick={() => {
                  setDiffTarget(null);
                  setDiffData(null);
                }}
                className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-hover shrink-0"
                aria-label="Back to Git status"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : (
              <GitBranch className="w-4 h-4 text-accent shrink-0" />
            )}
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-ink truncate leading-tight">
                {diffTarget ? diffTarget.path : "Git Control"}
              </h2>
              <div className="text-[10.5px] text-ink-dim font-mono truncate">
                {diffTarget
                  ? diffTarget.staged
                    ? "Staged diff (HEAD -> Index)"
                    : "Working tree diff"
                  : activeProject.name}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {diffTarget ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void openFile(diffTarget.path, true);
                }}
                className="h-7 px-2 rounded-lg bg-canvas border border-line text-[11px] font-medium text-accent flex items-center gap-1"
              >
                <Code2 className="w-3 h-3" />
                Code
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void refreshGitStatus(activeProject.name)}
                className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-hover"
                aria-label="Refresh Git status"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${gitLoading ? "animate-spin" : ""}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-hover"
              aria-label="Close Git sheet"
              data-testid="close-git-sheet-btn"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Diff sub-view vs Status/Commit view */}
        {diffTarget ? (
          <div className="flex-1 min-h-0 overflow-y-auto bg-canvas">
            {diffLoading ? (
              <div className="py-12 text-center text-[12.5px] text-ink-muted">Loading diff…</div>
            ) : diffError ? (
              <div className="m-3 rounded-xl bg-err/10 border border-err/30 px-3 py-2.5 text-[12px] text-err">
                {diffError}
              </div>
            ) : diffData && !diffData.unifiedDiff.trim() && diffData.oldText === diffData.newText ? (
              <div className="py-12 text-center text-[12.5px] text-ink-muted">
                No text differences found.
              </div>
            ) : diffData ? (
              <div className="p-2">
                {diffData.truncated && (
                  <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-warn/10 border border-warn/30 text-[11px] text-warn">
                    Diff truncated to keep mobile view responsive.
                  </div>
                )}
                <GitUnifiedDiffView diff={diffData} />
              </div>
            ) : null}
          </div>
        ) : !gitStatus?.initialized ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-8">
            <div className="w-11 h-11 rounded-2xl bg-elevated border border-line flex items-center justify-center mb-3">
              <GitBranch className="w-5 h-5 text-ink-dim" />
            </div>
            <h3 className="text-[14.5px] font-semibold text-ink mb-1">
              Git not initialized
            </h3>
            <p className="text-[12.5px] text-ink-muted mb-4 max-w-[270px] leading-relaxed">
              Initialize Git in <code className="font-mono text-ink">{activeProject.name}</code>. A default{" "}
              <code className="font-mono text-ink">.gitignore</code> covering{" "}
              <code className="font-mono">.env</code>, <code className="font-mono">.env.*</code>, and{" "}
              <code className="font-mono">node_modules/</code> will be added automatically if missing.
            </p>
            <button
              type="button"
              disabled={gitLoading}
              data-testid="git-init-btn"
              onClick={() => void initializeGit()}
              className="h-9 px-4 rounded-xl bg-accent-dim text-white text-[12.5px] font-medium hover:bg-accent disabled:opacity-40"
            >
              Initialize Git
            </button>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3">
            {/* Branch & Remote row */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Switch branch"
                  aria-haspopup="dialog"
                  aria-expanded={branchSheetOpen}
                  data-testid="git-branch-select"
                  onClick={() => setBranchSheetOpen(true)}
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[#0b101b] border border-[#2a3952] hover:border-accent/50 text-[12px] font-mono text-[#eef2f8] flex items-center justify-between gap-1.5 transition-colors"
                >
                  <span className="flex items-center gap-1.5 min-w-0 flex-1">
                    <GitBranch className="w-3.5 h-3.5 text-accent shrink-0" />
                    <span className="truncate">{gitStatus.branch || "HEAD"}</span>
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-[#6c7d97] shrink-0" />
                </button>
                {branchSheetOpen &&
                  createPortal(
                    <GitBranchSheet
                      currentBranch={gitStatus.branch}
                      branches={gitStatus.branches}
                      onClose={() => setBranchSheetOpen(false)}
                      onSelectBranch={(b) => {
                        setBranchSheetOpen(false);
                        if (b && b !== gitStatus.branch) {
                          void switchOrCreateGitBranch(b, false);
                        }
                      }}
                      onNewBranch={() => {
                        setBranchSheetOpen(false);
                        setNewBranchOpen(true);
                      }}
                    />,
                    document.body
                  )}
                <button
                  type="button"
                  data-testid="git-new-branch-toggle"
                  onClick={() => setNewBranchOpen((v) => !v)}
                  className="h-8 px-2 rounded-lg bg-elevated border border-line hover:border-line-strong text-[11px] font-medium text-ink flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 text-accent" />
                  Branch
                </button>
                <button
                  type="button"
                  disabled={gitLoading}
                  data-testid="git-pull-btn"
                  onClick={() => void handleRemote("pull")}
                  className="h-8 px-2 rounded-lg bg-elevated border border-line hover:border-line-strong text-[11px] font-medium text-ink flex items-center gap-1 shrink-0 disabled:opacity-40"
                  title="Git pull"
                >
                  <ArrowDown className="w-3.5 h-3.5 text-ink-muted" />
                  {gitStatus.behind > 0 && <span className="tabular-nums">{gitStatus.behind}</span>}
                </button>
                <button
                  type="button"
                  disabled={gitLoading}
                  data-testid="git-push-btn"
                  onClick={() => void handleRemote("push")}
                  className="h-8 px-2 rounded-lg bg-elevated border border-line hover:border-line-strong text-[11px] font-medium text-ink flex items-center gap-1 shrink-0 disabled:opacity-40"
                  title="Git push"
                >
                  <ArrowUp className="w-3.5 h-3.5 text-ink-muted" />
                  {gitStatus.ahead > 0 && <span className="tabular-nums">{gitStatus.ahead}</span>}
                </button>
              </div>

              {newBranchOpen && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    data-testid="git-new-branch-input"
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleBranchCreate();
                    }}
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder="feature/my-branch"
                    className="flex-1 h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                  />
                  <button
                    type="button"
                    data-testid="git-create-branch-btn"
                    disabled={!newBranchName.trim() || gitLoading}
                    onClick={() => void handleBranchCreate()}
                    className="h-8 px-3 rounded-lg bg-accent-dim text-white text-[11.5px] font-medium hover:bg-accent disabled:opacity-40 shrink-0"
                  >
                    Create
                  </button>
                </div>
              )}

              {remoteError && (
                <div className="rounded-xl bg-err/10 border border-err/30 px-3 py-2 flex items-start gap-2 text-[11.5px] text-err">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span className="break-words">{remoteError}</span>
                </div>
              )}
            </div>

            {/* Sensitive file staging confirmation */}
            {pendingSensitiveStage && (
              <div
                data-testid="sensitive-stage-warning"
                className="rounded-xl bg-warn/10 border border-warn/40 p-3 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                  <div className="text-[11.5px] text-ink space-y-1 min-w-0">
                    <div className="font-semibold text-warn">
                      Warning: Sensitive file detected
                    </div>
                    <p className="m-0 text-ink-muted">
                      Are you sure you want to stage potential secrets or private keys?
                    </p>
                    <ul className="m-0 pl-4 font-mono text-[11px] text-warn">
                      {pendingSensitiveStage.sensitiveFiles.map((p) => (
                        <li key={p} className="break-all">
                          {p}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingSensitiveStage(null)}
                    className="h-7 px-2.5 rounded-lg bg-elevated border border-line text-[11px] font-medium text-ink-muted hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-sensitive-stage-btn"
                    onClick={() => {
                      const target = pendingSensitiveStage;
                      setPendingSensitiveStage(null);
                      void stageGit({
                        paths: target.paths,
                        all: target.all,
                        action: "stage",
                      });
                    }}
                    className="h-7 px-2.5 rounded-lg bg-warn text-[#1f1600] text-[11px] font-semibold"
                  >
                    Stage Anyway
                  </button>
                </div>
              </div>
            )}

            {/* Staged Files */}
            <section className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11.5px] font-semibold text-ink-muted uppercase tracking-wide m-0">
                  Staged ({gitStatus.staged.length})
                </h3>
                {gitStatus.staged.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void stageGit({ all: true, action: "unstage" })}
                    className="text-[11px] text-accent hover:underline"
                  >
                    Unstage all
                  </button>
                )}
              </div>
              {gitStatus.staged.length === 0 ? (
                <p className="text-[11.5px] text-ink-dim m-0 py-1">No staged changes.</p>
              ) : (
                <div className="rounded-xl bg-canvas border border-line divide-y divide-line">
                  {gitStatus.staged.map((f) => (
                    <GitFileRow
                      key={`staged:${f.path}`}
                      file={f}
                      staged
                      onOpenDiff={() => setDiffTarget({ path: f.path, staged: true })}
                      onToggle={() => void stageGit({ paths: [f.path], action: "unstage" })}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Unstaged & Untracked Changes */}
            <section className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11.5px] font-semibold text-ink-muted uppercase tracking-wide m-0">
                  Changes ({unstagedAndUntracked.length})
                </h3>
                {unstagedAndUntracked.length > 0 && (
                  <button
                    type="button"
                    data-testid="git-stage-all-btn"
                    onClick={() => requestStage({ all: true })}
                    className="text-[11px] text-accent hover:underline"
                  >
                    Stage all
                  </button>
                )}
              </div>
              {unstagedAndUntracked.length === 0 ? (
                <div
                  data-testid="git-clean-banner"
                  className="rounded-xl bg-ok/10 border border-ok/25 px-3 py-2 flex items-center gap-2 text-[12px] text-ok"
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {gitStatus.staged.length > 0
                      ? "All changes staged and ready to commit."
                      : "Working tree clean."}
                  </span>
                </div>
              ) : (
                <div className="rounded-xl bg-canvas border border-line divide-y divide-line">
                  {unstagedAndUntracked.map((f) => (
                    <GitFileRow
                      key={`chg:${f.status}:${f.path}`}
                      file={f}
                      staged={false}
                      onOpenDiff={() => setDiffTarget({ path: f.path, staged: false })}
                      onToggle={() => requestStage({ paths: [f.path] })}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* Commit Box Footer */}
        {!diffTarget && gitStatus?.initialized && (
          <div className="px-3.5 py-2.5 border-t border-line bg-surface space-y-2 pb-safe shrink-0">
            <input
              type="text"
              data-testid="git-commit-input"
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && gitStatus.staged.length > 0 && commitMsg.trim()) {
                  void handleCommit();
                }
              }}
              placeholder="Commit message…"
              className="w-full h-9 px-3 rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none text-[12.5px] text-ink placeholder:text-ink-dim"
            />
            <button
              type="button"
              data-testid="git-commit-btn"
              disabled={gitLoading || gitStatus.staged.length === 0 || !commitMsg.trim()}
              onClick={() => void handleCommit()}
              className="w-full h-9 rounded-xl bg-ok text-[#062116] text-[12.5px] font-semibold hover:brightness-110 disabled:opacity-40"
            >
              Commit {gitStatus.staged.length > 0 ? `(${gitStatus.staged.length})` : ""}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function GitFileRow({
  file,
  staged,
  onOpenDiff,
  onToggle,
}: {
  file: GitFileStatus;
  staged: boolean;
  onOpenDiff: () => void;
  onToggle: () => void;
}) {
  const sensitive = Boolean(file.sensitive || isSensitiveClientPath(file.path));
  const badgeColor =
    file.status === "D"
      ? "text-err"
      : file.status === "A" || file.status === "?"
        ? "text-ok"
        : "text-warn";

  return (
    <div className="px-2.5 py-1.5 flex items-center gap-1.5">
      <button
        type="button"
        onClick={onOpenDiff}
        data-testid={`git-diff-file-${file.path}`}
        className="flex-1 min-w-0 py-1 text-left flex items-center gap-2"
      >
        <span className={`w-4 text-center text-[11px] font-mono font-bold shrink-0 ${badgeColor}`}>
          {file.status === "?" ? "U" : file.status}
        </span>
        <span className="text-[12px] font-mono text-ink truncate flex-1">{file.path}</span>
        {sensitive && (
          <AlertTriangle
            className="w-3.5 h-3.5 text-warn shrink-0"
            aria-label="Sensitive file warning"
          />
        )}
      </button>
      <button
        type="button"
        data-testid={`git-${staged ? "unstage" : "stage"}-${file.path}`}
        onClick={onToggle}
        className="h-7 w-7 rounded-lg bg-elevated border border-line hover:border-line-strong text-ink flex items-center justify-center shrink-0"
        aria-label={staged ? `Unstage ${file.path}` : `Stage ${file.path}`}
        title={staged ? "Unstage" : "Stage"}
      >
        {staged ? <Minus className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

export function GitBranchSheet({
  currentBranch,
  branches,
  onClose,
  onSelectBranch,
  onNewBranch,
}: {
  currentBranch: string | null;
  branches: string[];
  onClose: () => void;
  onSelectBranch: (branch: string) => void;
  onNewBranch: () => void;
}) {
  const uniqueBranches =
    currentBranch && !branches.includes(currentBranch)
      ? [currentBranch, ...branches]
      : branches;

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label="Switch branch"
      data-testid="git-branch-sheet"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-t-2xl sm:rounded-2xl bg-[#0b101b] border border-[#233046] shadow-2xl overflow-hidden max-h-[72dvh] flex flex-col pb-safe"
        onClick={(ev) => ev.stopPropagation()}
      >
        <div className="flex justify-center pt-2.5 pb-1 shrink-0 sm:hidden">
          <span className="w-9 h-1 rounded-full bg-[#2a3952]" />
        </div>

        <div className="px-4 py-3 border-b border-[#1d283b] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranch className="w-4 h-4 text-accent shrink-0" />
            <h2 className="text-[15px] font-semibold text-[#eef2f8] truncate">
              Switch Branch
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-lg flex items-center justify-center text-[#98a8c0] hover:text-[#eef2f8] hover:bg-[#182233] shrink-0"
            aria-label="Close branch switcher"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 overflow-y-auto flex-1 min-h-0 space-y-1.5">
          <button
            type="button"
            onClick={onNewBranch}
            data-testid="git-branch-sheet-new-btn"
            className="w-full min-h-[44px] px-3.5 rounded-xl bg-accent-dim hover:bg-accent text-white text-[13px] font-semibold flex items-center justify-center gap-2 transition-colors mb-2"
          >
            <Plus className="w-4 h-4 shrink-0" />
            New Branch
          </button>

          {uniqueBranches.length === 0 ? (
            <div className="rounded-xl bg-[#121926] border border-[#233046] px-4 py-5 text-center text-[12.5px] text-[#98a8c0]">
              No branches found yet.
            </div>
          ) : (
            uniqueBranches.map((branch) => {
              const selected = branch === currentBranch;
              return (
                <button
                  key={branch}
                  type="button"
                  data-testid={`git-branch-row-${branch}`}
                  onClick={() => onSelectBranch(branch)}
                  className={`w-full min-h-[48px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2.5 transition-colors ${
                    selected
                      ? "bg-[#121926] border-accent/45 text-[#eef2f8]"
                      : "bg-[#0f1623] border-[#1d283b] hover:bg-[#162032] text-[#d6e0f0]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <GitBranch
                      className={`w-4 h-4 shrink-0 ${
                        selected ? "text-accent" : "text-[#6c7d97]"
                      }`}
                    />
                    <span className="text-[13px] font-mono truncate">{branch}</span>
                  </div>
                  {selected && <Check className="w-4 h-4 text-accent shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

function GitUnifiedDiffView({ diff }: { diff: GitDiffResponse }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent || !diff.path) return;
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
  }, [diff.path, diff.oldText, diff.newText]);

  return <div ref={hostRef} className="cm-diff-host rounded-xl border border-line overflow-hidden" />;
}
