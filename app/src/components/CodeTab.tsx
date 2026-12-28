import { useEffect, useRef, useState } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import {
  Check,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  WrapText,
  X,
} from "lucide-react";
import { loadLanguageExtension } from "../lib/lang.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type { CodeContextChip } from "../types.ts";

interface SymbolKey {
  label: string;
  insert?: string;
  action?: "tab" | "undo" | "redo";
  ariaLabel?: string;
}

const SYMBOL_KEYS: SymbolKey[] = [
  { label: "Tab", action: "tab", ariaLabel: "Insert tab" },
  { label: "Undo", action: "undo", ariaLabel: "Undo" },
  { label: "Redo", action: "redo", ariaLabel: "Redo" },
  { label: "{", insert: "{" },
  { label: "}", insert: "}" },
  { label: "(", insert: "(" },
  { label: ")", insert: ")" },
  { label: "[", insert: "[" },
  { label: "]", insert: "]" },
  { label: "=>", insert: " => " },
  { label: "/", insert: "/" },
  { label: ";", insert: ";" },
  { label: '"', insert: '"' },
  { label: "'", insert: "'" },
];

export function CodeTab() {
  const activeTab = useIdeStore((s) => s.activeTab);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const files = useIdeStore((s) => s.files);
  const filesLoading = useIdeStore((s) => s.filesLoading);
  const filesDrawerOpen = useIdeStore((s) => s.filesDrawerOpen);
  const setFilesDrawerOpen = useIdeStore((s) => s.setFilesDrawerOpen);
  const activeFilePath = useIdeStore((s) => s.activeFilePath);
  const editorContent = useIdeStore((s) => s.editorContent);
  const fileLoading = useIdeStore((s) => s.fileLoading);
  const fileSaving = useIdeStore((s) => s.fileSaving);
  const fileDirty = useIdeStore((s) => s.fileDirty);
  const lineWrap = useIdeStore((s) => s.lineWrap);
  const toggleLineWrap = useIdeStore((s) => s.toggleLineWrap);
  const setEditorContent = useIdeStore((s) => s.setEditorContent);
  const externalEditorRevision = useIdeStore((s) => s.externalEditorRevision);
  const refreshFiles = useIdeStore((s) => s.refreshFiles);
  const openFile = useIdeStore((s) => s.openFile);
  const saveActiveFile = useIdeStore((s) => s.saveActiveFile);
  const createEntry = useIdeStore((s) => s.createEntry);
  const renameEntry = useIdeStore((s) => s.renameEntry);
  const deleteEntry = useIdeStore((s) => s.deleteEntry);
  const attachContextAndOpenChat = useIdeStore((s) => s.attachContextAndOpenChat);

  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const wrapCompartmentRef = useRef(new Compartment());
  const applyingExternalRef = useRef(false);

  const [selectionChip, setSelectionChip] = useState<CodeContextChip | null>(null);
  const [createMode, setCreateMode] = useState<"file" | "dir" | null>(null);
  const [newEntryPath, setNewEntryPath] = useState("");
  const [creatingEntry, setCreatingEntry] = useState(false);

  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);

  const [deletingTarget, setDeletingTarget] = useState<{ path: string; kind: "file" | "dir" } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Anchor the sticky Symbol Accessory Bar directly above the Android soft keyboard
  // when a browser does not shrink window.innerHeight on keyboard open.
  const [keyboardOffsetPx, setKeyboardOffsetPx] = useState(0);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const updateOffset = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      setKeyboardOffsetPx(inset > 40 ? inset : 0);
    };
    updateOffset();
    vv.addEventListener("resize", updateOffset);
    vv.addEventListener("scroll", updateOffset);
    window.addEventListener("resize", updateOffset);
    return () => {
      vv.removeEventListener("resize", updateOffset);
      vv.removeEventListener("scroll", updateOffset);
      window.removeEventListener("resize", updateOffset);
    };
  }, []);

  const activeFilePathRef = useRef<string | null>(activeFilePath);
  activeFilePathRef.current = activeFilePath;

  // Mount CodeMirror 6 instance once when editor container exists
  useEffect(() => {
    const parent = editorContainerRef.current;
    if (!parent) return;

    const state = EditorState.create({
      doc: editorContent,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        oneDark,
        EditorView.contentAttributes.of({
          autocorrect: "off",
          autocapitalize: "off",
          spellcheck: "false",
          autocomplete: "off",
          "data-gramm": "false",
        }),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        langCompartmentRef.current.of([]),
        wrapCompartmentRef.current.of(lineWrap ? EditorView.lineWrapping : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingExternalRef.current) {
            setEditorContent(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const sel = update.state.selection.main;
            const path = activeFilePathRef.current;
            if (path && sel.from !== sel.to) {
              const startLine = update.state.doc.lineAt(sel.from).number;
              const endLine = update.state.doc.lineAt(sel.to).number;
              const rawSnippet = update.state.sliceDoc(sel.from, sel.to);
              const snippet = rawSnippet.slice(0, 4000);
              setSelectionChip({ filePath: path, startLine, endLine, snippet });
            } else {
              setSelectionChip(null);
            }
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally run once on mount; doc updates flow through externalEditorRevision
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-measure CodeMirror whenever tab becomes visible after display:none
  useEffect(() => {
    if (activeTab === "code" && viewRef.current) {
      viewRef.current.requestMeasure();
    }
  }, [activeTab]);

  // Reconfigure line wrapping dynamically
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(
        lineWrap ? EditorView.lineWrapping : []
      ),
    });
  }, [lineWrap]);

  // Lazy-load language extension when active file changes
  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    if (!view || !activeFilePath) return;

    void loadLanguageExtension(activeFilePath).then((exts) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: langCompartmentRef.current.reconfigure(exts),
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeFilePath]);

  // Sync external file loads into CodeMirror without resetting on every keystroke
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc === editorContent) return;

    applyingExternalRef.current = true;
    view.dispatch({
      changes: { from: 0, to: currentDoc.length, insert: editorContent },
    });
    applyingExternalRef.current = false;
    setSelectionChip(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalEditorRevision, activeFilePath]);

  const handleSymbolPress = (key: SymbolKey) => {
    const view = viewRef.current;
    if (!view || !activeFilePath) return;

    if (key.action === "undo") {
      undo(view);
      view.focus();
      return;
    }
    if (key.action === "redo") {
      redo(view);
      view.focus();
      return;
    }
    if (key.action === "tab") {
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: "  " },
        selection: { anchor: sel.from + 2 },
      });
      view.focus();
      return;
    }
    if (key.insert) {
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: key.insert },
        selection: { anchor: sel.from + key.insert.length },
      });
      view.focus();
    }
  };

  const handleCreateEntry = async () => {
    const trimmed = newEntryPath.trim();
    if (!trimmed || !createMode) return;
    setCreatingEntry(true);
    try {
      const ok = await createEntry(trimmed, createMode);
      if (ok) {
        setNewEntryPath("");
        setCreateMode(null);
      }
    } finally {
      setCreatingEntry(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!renamingPath || !renameValue.trim()) return;
    setRenameBusy(true);
    try {
      const ok = await renameEntry(renamingPath, renameValue.trim());
      if (ok) {
        setRenamingPath(null);
        setRenameValue("");
      }
    } finally {
      setRenameBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingTarget) return;
    setDeleteBusy(true);
    try {
      const ok = await deleteEntry(deletingTarget.path);
      if (ok) {
        setDeletingTarget(null);
      }
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="relative flex flex-col h-full w-full min-h-0 overflow-hidden bg-canvas">
      {/* Compact Editor Toolbar */}
      <div className="shrink-0 h-10 px-2 bg-surface border-b border-line flex items-center justify-between gap-1.5">
        <button
          type="button"
          onClick={() => setFilesDrawerOpen(!filesDrawerOpen)}
          data-testid="toggle-files-btn"
          className="h-7 px-2.5 rounded-lg bg-elevated border border-line hover:border-line-strong flex items-center gap-1.5 min-w-0 max-w-[205px]"
        >
          {filesDrawerOpen ? (
            <FolderOpen className="w-3.5 h-3.5 text-accent shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-accent shrink-0" />
          )}
          <span className="text-[12px] font-mono text-ink truncate">
            {activeFilePath || "Files"}
          </span>
          {fileDirty && (
            <span
              data-testid="file-dirty-dot"
              className="w-1.5 h-1.5 rounded-full bg-warn shrink-0"
              title="Unsaved changes"
            />
          )}
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={toggleLineWrap}
            className={`h-7 w-7 rounded-lg border flex items-center justify-center transition-colors ${
              lineWrap
                ? "bg-accent/15 border-accent/40 text-accent"
                : "bg-elevated border-line text-ink-muted hover:text-ink"
            }`}
            aria-label="Toggle line wrap"
            title="Toggle line wrap"
          >
            <WrapText className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={!activeFilePath || !fileDirty || fileSaving}
            onClick={() => void saveActiveFile()}
            data-testid="save-file-btn"
            className={`h-7 px-2.5 rounded-lg border flex items-center gap-1 text-[11.5px] font-medium transition-colors disabled:opacity-40 ${
              fileDirty
                ? "bg-ok/20 border-ok/50 text-ok hover:bg-ok/30"
                : "bg-elevated border-line text-ink-muted"
            }`}
          >
            <Save className="w-3.5 h-3.5" />
            {fileSaving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>

      {/* Editor Body */}
      <div className="relative flex-1 min-h-0 w-full overflow-hidden">
        <div
          ref={editorContainerRef}
          className={`cm-host ${activeFilePath ? "block" : "hidden"}`}
          data-testid="codemirror-editor"
        />

        {!activeFilePath && (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 py-8">
            <File className="w-8 h-8 text-ink-dim mb-2.5" />
            <p className="text-[13.5px] font-medium text-ink mb-1">
              {activeProjectId ? "Open a file to edit" : "No project selected"}
            </p>
            <p className="text-[12px] text-ink-muted mb-4 max-w-[240px]">
              Browse your project tree with instant offline read cache.
            </p>
            {activeProjectId && (
              <button
                type="button"
                onClick={() => setFilesDrawerOpen(true)}
                className="h-9 px-4 rounded-xl bg-accent-dim text-white text-[12.5px] font-medium hover:bg-accent"
              >
                Browse Files
              </button>
            )}
          </div>
        )}

        {fileLoading && activeFilePath && (
          <div className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-elevated/90 border border-line text-[10.5px] text-ink-muted pointer-events-none">
            Syncing…
          </div>
        )}

        {/* Floating "Ask Antigravity" selection pill (no mount transition for crisp first paint) */}
        {selectionChip && activeFilePath && (
          <button
            type="button"
            data-testid="ask-antigravity-pill"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              attachContextAndOpenChat(selectionChip);
              setSelectionChip(null);
            }}
            className="absolute bottom-3 right-3 z-20 h-9 px-3 rounded-full bg-accent-dim text-white shadow-xl border border-accent/60 flex items-center gap-1.5 text-[12px] font-semibold hover:bg-accent active:opacity-85"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Ask Antigravity (L{selectionChip.startLine}
            {selectionChip.endLine !== selectionChip.startLine
              ? `-${selectionChip.endLine}`
              : ""}
            )
          </button>
        )}

        {/* Slide-over File Explorer Drawer */}
        {filesDrawerOpen && (
          <div className="absolute inset-0 z-30 flex">
            <div
              data-testid="files-drawer"
              className="w-[86%] max-w-[320px] h-full bg-surface border-r border-line-strong shadow-2xl flex flex-col"
            >
              <div className="h-10 px-2.5 border-b border-line flex items-center justify-between gap-1 shrink-0">
                <span className="text-[12px] font-semibold text-ink truncate">Files</span>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    data-testid="drawer-new-file-btn"
                    onClick={() => {
                      setCreateMode(createMode === "file" ? null : "file");
                      setNewEntryPath("");
                    }}
                    className={`h-7 px-2 rounded-lg text-[10.5px] font-medium flex items-center gap-1 whitespace-nowrap ${
                      createMode === "file"
                        ? "bg-accent/20 text-accent"
                        : "bg-elevated border border-line text-ink hover:border-line-strong"
                    }`}
                    title="New file"
                    aria-label="New file"
                  >
                    <FilePlus className="w-3 h-3 text-accent shrink-0" />
                    <span>+ File</span>
                  </button>
                  <button
                    type="button"
                    data-testid="drawer-new-folder-btn"
                    onClick={() => {
                      setCreateMode(createMode === "dir" ? null : "dir");
                      setNewEntryPath("");
                    }}
                    className={`h-7 px-2 rounded-lg text-[10.5px] font-medium flex items-center gap-1 whitespace-nowrap ${
                      createMode === "dir"
                        ? "bg-accent/20 text-accent"
                        : "bg-elevated border border-line text-ink hover:border-line-strong"
                    }`}
                    title="New folder"
                    aria-label="New folder"
                  >
                    <FolderPlus className="w-3 h-3 text-warn shrink-0" />
                    <span>+ Folder</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshFiles()}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-hover"
                    aria-label="Refresh files"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${filesLoading ? "animate-spin" : ""}`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilesDrawerOpen(false)}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-hover"
                    aria-label="Close files drawer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Quick create file / folder input */}
              {createMode && (
                <div className="p-2 border-b border-line bg-elevated/60 space-y-1.5 shrink-0">
                  <div className="flex items-center justify-between text-[11px] text-ink-muted">
                    <span>{createMode === "dir" ? "New folder path" : "New file path"}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setCreateMode(null);
                        setNewEntryPath("");
                      }}
                      className="text-ink-dim hover:text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      data-testid="drawer-create-input"
                      value={newEntryPath}
                      onChange={(e) => setNewEntryPath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleCreateEntry();
                        if (e.key === "Escape") {
                          setCreateMode(null);
                          setNewEntryPath("");
                        }
                      }}
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder={createMode === "dir" ? "src/utils" : "src/new-file.ts"}
                      className="flex-1 h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                    />
                    <button
                      type="button"
                      data-testid="drawer-create-submit"
                      disabled={!activeProjectId || !newEntryPath.trim() || creatingEntry}
                      onClick={() => void handleCreateEntry()}
                      className="h-8 px-2.5 rounded-lg bg-accent-dim text-white text-[11.5px] font-medium hover:bg-accent shrink-0 disabled:opacity-40"
                    >
                      Create
                    </button>
                  </div>
                </div>
              )}

              <div className="flex-1 min-h-0 overflow-y-auto py-1">
                {files.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[12px] text-ink-dim">
                    {filesLoading ? "Loading files…" : "No files yet"}
                  </div>
                ) : (
                  files.map((entry) => {
                    const depth = entry.path.split("/").length - 1;
                    const isDir = entry.kind === "dir";
                    const isActive = entry.path === activeFilePath;
                    const isRenaming = renamingPath === entry.path;

                    if (isRenaming) {
                      return (
                        <div
                          key={entry.path}
                          className="px-2 py-1.5 flex items-center gap-1 bg-elevated/80 border-y border-line"
                        >
                          <input
                            type="text"
                            autoFocus
                            data-testid="drawer-rename-input"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void handleRenameSubmit();
                              if (e.key === "Escape") {
                                setRenamingPath(null);
                                setRenameValue("");
                              }
                            }}
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            className="flex-1 h-7 px-2 rounded bg-canvas border border-accent text-[11.5px] font-mono text-ink focus:outline-none"
                          />
                          <button
                            type="button"
                            data-testid="drawer-rename-submit"
                            disabled={renameBusy || !renameValue.trim()}
                            onClick={() => void handleRenameSubmit()}
                            className="h-7 w-7 rounded bg-ok/20 text-ok flex items-center justify-center shrink-0 disabled:opacity-40"
                            aria-label="Confirm rename"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingPath(null);
                              setRenameValue("");
                            }}
                            className="h-7 w-7 rounded bg-canvas text-ink-muted flex items-center justify-center shrink-0"
                            aria-label="Cancel rename"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={entry.path}
                        style={{ paddingLeft: `${10 + depth * 12}px` }}
                        className={`pr-1.5 py-1 flex items-center gap-1 text-[12.5px] transition-colors ${
                          isActive ? "bg-accent/15 text-accent" : "hover:bg-hover/70"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (!isDir) void openFile(entry.path);
                          }}
                          className={`flex-1 min-w-0 py-1 text-left flex items-center gap-2 ${
                            isDir
                              ? "text-ink-muted font-medium cursor-default"
                              : isActive
                                ? "text-accent font-medium"
                                : "text-ink"
                          }`}
                        >
                          {isDir ? (
                            <Folder className="w-3.5 h-3.5 text-warn/80 shrink-0" />
                          ) : (
                            <File className="w-3.5 h-3.5 text-ink-dim shrink-0" />
                          )}
                          <span className="truncate font-mono text-[12px]">{entry.name}</span>
                        </button>

                        <button
                          type="button"
                          data-testid={`rename-entry-${entry.path}`}
                          onClick={() => {
                            setRenamingPath(entry.path);
                            setRenameValue(entry.path);
                          }}
                          className="p-1.5 rounded-md text-ink-dim hover:text-ink hover:bg-elevated shrink-0"
                          aria-label={`Rename ${entry.path}`}
                          title="Rename"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          data-testid={`delete-entry-${entry.path}`}
                          onClick={() => setDeletingTarget({ path: entry.path, kind: entry.kind })}
                          className="p-1.5 rounded-md text-ink-dim hover:text-err hover:bg-err/10 shrink-0"
                          aria-label={`Delete ${entry.path}`}
                          title="Delete"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Inline delete confirmation inside drawer */}
              {deletingTarget && (
                <div
                  data-testid="delete-confirm-banner"
                  className="p-2.5 border-t border-err/40 bg-err/10 space-y-2 shrink-0"
                >
                  <p className="text-[11.5px] text-ink m-0 break-words">
                    Delete {deletingTarget.kind === "dir" ? "folder and its contents" : "file"}{" "}
                    <code className="font-mono text-err">{deletingTarget.path}</code>?
                  </p>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={deleteBusy}
                      onClick={() => setDeletingTarget(null)}
                      className="h-7 px-2.5 rounded-lg bg-elevated border border-line text-[11px] font-medium text-ink-muted hover:text-ink"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="confirm-delete-btn"
                      disabled={deleteBusy}
                      onClick={() => void handleDeleteConfirm()}
                      className="h-7 px-2.5 rounded-lg bg-err text-[#280707] text-[11px] font-semibold hover:brightness-110 disabled:opacity-40"
                    >
                      {deleteBusy ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className="flex-1 bg-black/50 backdrop-blur-[1px]"
              aria-label="Close file drawer backdrop"
              onClick={() => setFilesDrawerOpen(false)}
            />
          </div>
        )}
      </div>

      {/* Sticky Thumb Symbol Accessory Bar (keyboard-anchored via visualViewport + resizes-content) */}
      <div
        data-testid="symbol-bar"
        className="shrink-0 relative h-10 bg-surface border-t border-line flex items-center"
        style={
          keyboardOffsetPx > 0
            ? {
                position: "fixed",
                left: 0,
                right: 0,
                bottom: `${keyboardOffsetPx}px`,
                zIndex: 40,
              }
            : undefined
        }
      >
        <div className="flex-1 min-w-0 h-full flex items-center gap-1 px-1.5 overflow-x-auto no-scrollbar pr-6">
          {SYMBOL_KEYS.map((k) => (
            <button
              key={k.label}
              type="button"
              disabled={!activeFilePath}
              aria-label={k.ariaLabel ?? `Insert ${k.label}`}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => handleSymbolPress(k)}
              className="h-7 min-w-[34px] px-2 rounded-md bg-elevated border border-line active:bg-hover text-[12px] font-mono text-ink shrink-0 disabled:opacity-35 whitespace-nowrap"
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-6 bg-gradient-to-l from-surface to-transparent" />
      </div>
    </div>
  );
}
