import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Cpu,
  Eye,
  EyeOff,
  FileCode2,
  KeyRound,
  Plus,
  RefreshCw,
  Save,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  deleteRuleConfig,
  deleteSkillConfig,
  fetchEnvConfig,
  fetchMcpConfig,
  fetchRulesConfig,
  fetchSkillsConfig,
  saveEnvConfig,
  saveMcpConfig,
  saveRuleConfig,
  saveSkillConfig,
} from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";
import type {
  AllowedEnvFile,
  ConfigTabId,
  EnvEntry,
  ExecutionMode,
  McpConfig,
  McpServerEntry,
  ModelGroup,
  RuleFileRecord,
  SkillFileRecord,
} from "../types.ts";

const ENV_FILES: AllowedEnvFile[] = [".env", ".env.local", ".env.example"];

export function ConfigSheet() {
  const open = useIdeStore((s) => s.configSheetOpen);
  const configSheetTab = useIdeStore((s) => s.configSheetTab);
  const setOpen = useIdeStore((s) => s.setConfigSheetOpen);
  const setAuthModalOpen = useIdeStore((s) => s.setAuthModalOpen);
  const authenticated = useIdeStore((s) => s.authenticated);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const [tab, setTab] = useState<ConfigTabId>(configSheetTab);

  useEffect(() => {
    if (open) {
      setTab(configSheetTab);
    }
  }, [open, configSheetTab]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex flex-col justify-end"
      data-testid="config-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="w-full h-[88dvh] bg-surface border-t border-line-strong rounded-t-2xl flex flex-col overflow-hidden pb-safe shadow-2xl"
        data-testid="config-sheet"
      >
        {/* Header */}
        <div className="shrink-0 px-3.5 py-2.5 border-b border-line flex items-center justify-between gap-2 bg-elevated/60">
          <div className="flex items-center gap-2 min-w-0">
            <Settings className="w-4 h-4 text-accent shrink-0" />
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-ink truncate">
                Workspace Config
              </div>
              <div className="text-[10.5px] text-ink-muted truncate">
                {activeProject ? activeProject.name : "Global MCP config"}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setAuthModalOpen(true);
              }}
              data-testid="open-auth-modal-btn"
              className={`h-8 px-2.5 rounded-lg border text-[11px] font-medium flex items-center gap-1 shrink-0 transition-colors ${
                authenticated === false
                  ? "bg-warn/15 border-warn/40 text-warn hover:bg-warn/25"
                  : "bg-canvas border-line text-ink-muted hover:text-ink hover:border-line-strong"
              }`}
              title="Antigravity Google Sign-In"
            >
              <KeyRound className="w-3 h-3 shrink-0" />
              <span>{authenticated === false ? "Sign in" : "Account"}</span>
            </button>

            <button
              type="button"
              onClick={() => setOpen(false)}
              data-testid="config-sheet-close"
              className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
              aria-label="Close config sheet"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 5-Tab Segmented Switch */}
        <div className="shrink-0 px-2.5 py-2 border-b border-line bg-surface">
          <div className="grid grid-cols-5 gap-0.5 p-0.5 rounded-xl bg-canvas border border-line">
            {(
              [
                { id: "model", label: "Model", icon: Cpu },
                { id: "env", label: ".env", icon: KeyRound },
                { id: "rules", label: "Rules", icon: FileCode2 },
                { id: "skills", label: "Skills", icon: Sparkles },
                { id: "mcp", label: "MCP", icon: Server },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`config-tab-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={`h-8 rounded-lg flex items-center justify-center gap-1 text-[10.5px] font-medium transition-colors whitespace-nowrap px-1 ${
                    active ? "bg-elevated text-ink shadow-sm" : "text-ink-muted hover:text-ink"
                  }`}
                >
                  <Icon className="w-3 h-3 shrink-0" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Panel */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {tab === "model" && <ModelTab />}
          {tab === "env" && <EnvTab projectName={activeProject?.name ?? null} />}
          {tab === "rules" && <RulesTab projectName={activeProject?.name ?? null} />}
          {tab === "skills" && <SkillsTab projectName={activeProject?.name ?? null} />}
          {tab === "mcp" && <McpTab />}
        </div>
      </div>
    </div>
  );
}

// ==================== MODEL & AGENT TAB ====================

const EXECUTION_MODE_OPTIONS: Array<{
  id: ExecutionMode;
  label: string;
  desc: string;
  tone: "default" | "auto" | "warn";
}> = [
  {
    id: "default",
    label: "Request Review",
    desc: "Always pause for Allow / Deny before running commands.",
    tone: "default",
  },
  {
    id: "auto",
    label: "Auto",
    desc: "Auto-run safe workspace commands (build, test, lint, reads). Still review risky or outside-project commands.",
    tone: "auto",
  },
  {
    id: "always-proceed",
    label: "Always Proceed",
    desc: "Opt-in: auto-approve all permission requests without pausing.",
    tone: "warn",
  },
];

function findSelectedModelGroup(
  groups: ModelGroup[],
  activeBaseId: string | null | undefined,
  activeId: string | null | undefined
): ModelGroup | null {
  if (activeBaseId) {
    const exact = groups.find((g) => g.id === activeBaseId);
    if (exact) return exact;
  }
  if (activeId) {
    const byId = groups.find((g) => g.id === activeId);
    if (byId) return byId;
    const byVariant = groups.find(
      (g) => g.variantIds && Object.values(g.variantIds).includes(activeId)
    );
    if (byVariant) return byVariant;
  }
  return groups[0] ?? null;
}

function ModelTab() {
  const activeModel = useIdeStore((s) => s.activeModel);
  const modelGroups = useIdeStore((s) => s.modelGroups);
  const executionMode = useIdeStore((s) => s.executionMode);
  const modelsLoading = useIdeStore((s) => s.modelsLoading);
  const modelSwitching = useIdeStore((s) => s.modelSwitching);
  const modeSwitching = useIdeStore((s) => s.modeSwitching);
  const refreshModels = useIdeStore((s) => s.refreshModels);
  const selectModel = useIdeStore((s) => s.selectModel);
  const setExecutionMode = useIdeStore((s) => s.setExecutionMode);

  useEffect(() => {
    void refreshModels();
  }, [refreshModels]);

  const selectedGroup = findSelectedModelGroup(
    modelGroups,
    activeModel?.baseId,
    activeModel?.id
  );
  const selectedEffortValue =
    activeModel?.effortValue ??
    (selectedGroup?.efforts.some((e) => e.value === "high")
      ? "high"
      : selectedGroup?.efforts[0]?.value ?? null);

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="shrink-0 px-3 py-2 border-b border-line flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-dim">
            Active Model
          </div>
          <div className="text-[12.5px] font-medium text-ink truncate">
            {activeModel?.family || activeModel?.label || "Default model"}
            {activeModel?.effort ? (
              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[10px] font-semibold align-middle">
                {activeModel.effort}
              </span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshModels()}
          className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
          aria-label="Refresh models"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${modelsLoading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-4">
        {/* Base Models (one card per model — zero duplicate effort cards) */}
        <section className="space-y-1.5">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-dim px-0.5">
            Model
          </div>
          {modelsLoading && modelGroups.length === 0 ? (
            <div className="rounded-xl bg-canvas/70 border border-line px-4 py-5 text-center text-[12px] text-ink-muted">
              Loading available models…
            </div>
          ) : modelGroups.length === 0 ? (
            <div className="rounded-xl bg-canvas/70 border border-line px-4 py-5 text-center text-[12px] text-ink-muted">
              No model list reported by Antigravity yet. Using default model.
            </div>
          ) : (
            <div className="space-y-1.5">
              {modelGroups.map((group) => {
                const isActive = selectedGroup?.id === group.id;
                return (
                  <button
                    key={group.id}
                    type="button"
                    disabled={modelSwitching}
                    data-testid={`model-group-${group.id}`}
                    onClick={() => {
                      const nextEffort =
                        selectedEffortValue &&
                        group.efforts.some((e) => e.value === selectedEffortValue)
                          ? selectedEffortValue
                          : group.efforts.some((e) => e.value === "high")
                            ? "high"
                            : group.efforts[0]?.value ?? null;
                      void selectModel({
                        baseModelId: group.id,
                        effort: nextEffort,
                      });
                    }}
                    className={`w-full min-h-[48px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2.5 transition-colors disabled:opacity-50 ${
                      isActive
                        ? "bg-[#121926] border-accent/55 text-ink"
                        : "bg-elevated border-line hover:border-line-strong text-ink"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium truncate">{group.name}</div>
                      <div className="text-[10.5px] font-mono text-ink-dim truncate mt-0.5">
                        {group.id}
                        {group.efforts.length > 0
                          ? ` · ${group.efforts.length} effort levels`
                          : ""}
                      </div>
                    </div>
                    {isActive && <Check className="w-4 h-4 text-accent shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Dedicated Thinking Effort Segmented Selector (hidden if selected model has no effort levels) */}
        {selectedGroup && selectedGroup.efforts.length > 0 && (
          <section className="space-y-1.5" data-testid="thinking-effort-section">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-dim">
                Thinking Effort
              </span>
              <span className="text-[10.5px] text-ink-muted truncate max-w-[180px]">
                {selectedGroup.name}
              </span>
            </div>
            <div
              className="grid gap-1 p-1 rounded-xl bg-canvas border border-line"
              style={{
                gridTemplateColumns: `repeat(${Math.min(selectedGroup.efforts.length, 4)}, minmax(0, 1fr))`,
              }}
            >
              {selectedGroup.efforts.map((eff) => {
                const active = selectedEffortValue === eff.value;
                return (
                  <button
                    key={eff.value}
                    type="button"
                    disabled={modelSwitching}
                    data-testid={`effort-option-${eff.value}`}
                    onClick={() =>
                      void selectModel({
                        baseModelId: selectedGroup.id,
                        effort: eff.value,
                      })
                    }
                    className={`h-9 px-1.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap truncate disabled:opacity-50 ${
                      active
                        ? "bg-accent text-[#061224] shadow-sm"
                        : "text-ink-muted hover:text-ink hover:bg-elevated"
                    }`}
                  >
                    {eff.label === "Extra High" ? "XHigh" : eff.label}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Command Execution / Permissions Mode */}
        <section className="space-y-1.5 pt-1 border-t border-line" data-testid="execution-mode-section">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-dim px-0.5 pt-1.5">
            Command Execution
          </div>
          <div className="space-y-1.5">
            {EXECUTION_MODE_OPTIONS.map((opt) => {
              const active = executionMode === opt.id;
              const Icon =
                opt.id === "auto"
                  ? Zap
                  : opt.id === "always-proceed"
                    ? ShieldAlert
                    : ShieldCheck;
              const activeClasses =
                opt.tone === "auto"
                  ? "bg-ok/10 border-ok/45 text-ink"
                  : opt.tone === "warn"
                    ? "bg-warn/10 border-warn/45 text-ink"
                    : "bg-[#121926] border-accent/55 text-ink";
              const iconColor =
                opt.tone === "auto"
                  ? "text-ok"
                  : opt.tone === "warn"
                    ? "text-warn"
                    : "text-accent";

              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={modeSwitching}
                  data-testid={`execution-mode-${opt.id}`}
                  onClick={() => void setExecutionMode(opt.id)}
                  className={`w-full px-3 py-2.5 rounded-xl border text-left flex items-start gap-2.5 transition-colors disabled:opacity-50 ${
                    active
                      ? activeClasses
                      : "bg-elevated border-line hover:border-line-strong text-ink"
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${active ? iconColor : "text-ink-dim"}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold">{opt.label}</span>
                      {active && <Check className={`w-3.5 h-3.5 shrink-0 ${iconColor}`} />}
                    </div>
                    <p className="text-[11px] text-ink-muted leading-snug m-0 mt-0.5">
                      {opt.desc}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

// ==================== .env TAB ====================

function EnvTab({ projectName }: { projectName: string | null }) {
  const showToast = useIdeStore((s) => s.showToast);
  const [envFile, setEnvFile] = useState<AllowedEnvFile>(".env");
  const [rows, setRows] = useState<Array<EnvEntry & { id: string; revealed: boolean }>>([]);
  const [gitignored, setGitignored] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    if (!projectName) return;
    setLoading(true);
    try {
      const res = await fetchEnvConfig(projectName, envFile);
      setGitignored(res.gitignored);
      setRows(
        res.entries.map((e, i) => ({
          ...e,
          id: `${e.key}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          revealed: false,
        }))
      );
      setDirty(false);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to load env file");
    } finally {
      setLoading(false);
    }
  }, [projectName, envFile, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!projectName) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-ink-muted">
        Select a project to manage its .env files.
      </div>
    );
  }

  const addRow = () => {
    setRows((prev) => [
      ...prev,
      {
        id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        key: "",
        value: "",
        revealed: false,
      },
    ]);
    setDirty(true);
  };

  const handleSave = async () => {
    const cleaned = rows
      .map((r) => ({
        key: r.key.trim(),
        value: r.value,
        ...(r.comment?.trim() ? { comment: r.comment.trim() } : {}),
      }))
      .filter((r) => r.key.length > 0);

    setSaving(true);
    try {
      const res = await saveEnvConfig(projectName, envFile, cleaned);
      setGitignored(res.gitignored);
      setDirty(false);
      showToast("ok", `Saved ${envFile}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : `Failed to save ${envFile}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* File switcher */}
      <div className="shrink-0 px-3 py-2 border-b border-line flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {ENV_FILES.map((file) => (
            <button
              key={file}
              type="button"
              data-testid={`env-file-${file}`}
              onClick={() => setEnvFile(file)}
              className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-mono shrink-0 ${
                envFile === file
                  ? "bg-accent/15 border-accent/40 text-accent"
                  : "bg-canvas border-line text-ink-muted hover:text-ink"
              }`}
            >
              {file}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void load()}
          className="h-7 w-7 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
          aria-label="Reload env file"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2.5">
        {/* Non-gitignored warning */}
        {!loading && envFile !== ".env.example" && !gitignored && (
          <div
            data-testid="env-gitignore-warning"
            className="rounded-xl bg-warn/10 border border-warn/40 px-3 py-2 flex items-start gap-2 text-[11.5px] text-warn"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>{envFile}</strong> is not ignored by <code className="font-mono">.gitignore</code>.
              Add it before committing secrets.
            </span>
          </div>
        )}

        {rows.length === 0 && !loading ? (
          <div className="rounded-xl bg-canvas/70 border border-line px-4 py-6 text-center text-[12px] text-ink-muted">
            No variables in <code className="font-mono">{envFile}</code> yet.
          </div>
        ) : (
          rows.map((row) => (
            <div
              key={row.id}
              data-testid="env-var-row"
              className="rounded-xl bg-elevated border border-line p-2.5 space-y-1.5"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={row.key}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRows((prev) => prev.map((x) => (x.id === row.id ? { ...x, key: val } : x)));
                    setDirty(true);
                  }}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="KEY_NAME"
                  data-testid="env-key-input"
                  className="flex-1 h-8 px-2 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                />
                <button
                  type="button"
                  onClick={() => {
                    setRows((prev) => prev.filter((x) => x.id !== row.id));
                    setDirty(true);
                  }}
                  className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-dim hover:text-err flex items-center justify-center shrink-0"
                  aria-label="Delete variable"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type={row.revealed ? "text" : "password"}
                  value={row.value}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRows((prev) =>
                      prev.map((x) => (x.id === row.id ? { ...x, value: val } : x))
                    );
                    setDirty(true);
                  }}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="value"
                  data-testid="env-value-input"
                  className="flex-1 h-8 px-2 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                />
                <button
                  type="button"
                  data-testid="env-reveal-btn"
                  onClick={() =>
                    setRows((prev) =>
                      prev.map((x) => (x.id === row.id ? { ...x, revealed: !x.revealed } : x))
                    )
                  }
                  className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
                  aria-label={row.revealed ? "Mask value" : "Reveal value"}
                >
                  {row.revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          ))
        )}

        <button
          type="button"
          onClick={addRow}
          data-testid="env-add-btn"
          className="w-full h-9 rounded-xl bg-canvas border border-dashed border-line-strong hover:border-accent text-[12px] font-medium text-accent flex items-center justify-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Variable
        </button>
      </div>

      <div className="shrink-0 px-3 py-2.5 border-t border-line bg-elevated/50 flex items-center justify-between gap-2">
        <span className="text-[11px] text-ink-dim">
          {dirty ? "Unsaved changes" : envFile === ".env.example" ? "Template (0644)" : "Protected (0600)"}
        </span>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          data-testid="env-save-btn"
          className="h-8 px-3.5 rounded-lg bg-accent-dim text-white text-[12px] font-semibold hover:bg-accent disabled:opacity-50 flex items-center gap-1.5"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

// ==================== RULES TAB ====================

function RulesTab({ projectName }: { projectName: string | null }) {
  const showToast = useIdeStore((s) => s.showToast);
  const [rules, setRules] = useState<RuleFileRecord[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("AGENTS.md");
  const [draft, setDraft] = useState("");
  const [newRuleName, setNewRuleName] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    if (!projectName) return;
    setLoading(true);
    try {
      const list = await fetchRulesConfig(projectName);
      setRules(list);
      setConfirmDelete(false);
      setSelectedPath((cur) => {
        const match = list.find((r) => r.path === cur) ?? list[0];
        if (match) {
          setDraft(match.content);
          return match.path;
        }
        setDraft("");
        return "AGENTS.md";
      });
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to load rules");
    } finally {
      setLoading(false);
    }
  }, [projectName, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!projectName) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-ink-muted">
        Select a project to manage agent rules.
      </div>
    );
  }

  const selectRule = (path: string) => {
    setSelectedPath(path);
    setConfirmDelete(false);
    const found = rules.find((r) => r.path === path);
    setDraft(found?.content ?? "");
  };

  const handleCreateRule = () => {
    const raw = newRuleName.trim();
    if (!raw) return;
    const fileName = raw.endsWith(".md") ? raw : `${raw}.md`;
    const targetPath = fileName === "AGENTS.md" ? "AGENTS.md" : `.agent/rules/${fileName}`;
    setNewRuleName("");
    setSelectedPath(targetPath);
    setConfirmDelete(false);
    const existing = rules.find((r) => r.path === targetPath);
    setDraft(existing?.content ?? `# ${fileName.replace(/\.md$/, "")}\n\n`);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await saveRuleConfig(projectName, selectedPath, draft);
      setRules((prev) => {
        const others = prev.filter((r) => r.path !== saved.path);
        return [saved, ...others].sort((a, b) => {
          if (a.path === "AGENTS.md") return -1;
          if (b.path === "AGENTS.md") return 1;
          return a.path.localeCompare(b.path);
        });
      });
      showToast("ok", `Saved ${saved.path}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to save rule");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    try {
      await deleteRuleConfig(projectName, selectedPath);
      setConfirmDelete(false);
      showToast("ok", `Deleted ${selectedPath}`);
      await load();
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to delete rule");
    }
  };

  const existsOnDisk = rules.some((r) => r.path === selectedPath);

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Rule selector & quick create */}
      <div className="shrink-0 p-3 border-b border-line space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            data-testid="rule-pill-AGENTS.md"
            onClick={() => selectRule("AGENTS.md")}
            className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-mono shrink-0 ${
              selectedPath === "AGENTS.md"
                ? "bg-accent/15 border-accent/40 text-accent"
                : "bg-canvas border-line text-ink-muted hover:text-ink"
            }`}
          >
            AGENTS.md
          </button>
          {rules
            .filter((r) => r.path !== "AGENTS.md")
            .map((r) => (
              <button
                key={r.path}
                type="button"
                onClick={() => selectRule(r.path)}
                className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-mono shrink-0 ${
                  selectedPath === r.path
                    ? "bg-accent/15 border-accent/40 text-accent"
                    : "bg-canvas border-line text-ink-muted hover:text-ink"
                }`}
              >
                {r.name}
              </button>
            ))}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newRuleName}
            onChange={(e) => setNewRuleName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateRule();
            }}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="New rule name (e.g. style.md)"
            data-testid="new-rule-input"
            className="flex-1 h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
          />
          <button
            type="button"
            disabled={!newRuleName.trim()}
            onClick={handleCreateRule}
            className="h-8 px-2.5 rounded-lg bg-elevated border border-line text-[11.5px] font-medium text-accent disabled:opacity-40 shrink-0 flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            New
          </button>
        </div>
      </div>

      {/* Inline Delete Confirm */}
      {confirmDelete && (
        <div className="shrink-0 mx-3 mt-2 px-3 py-2 rounded-xl bg-err/10 border border-err/40 flex items-center justify-between gap-2 text-[11.5px] text-err">
          <span className="truncate">Delete {selectedPath}?</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="h-7 px-2 rounded-lg bg-canvas border border-line text-ink text-[11px]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="h-7 px-2 rounded-lg bg-err text-[#1e0505] font-semibold text-[11px]"
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Markdown Editor */}
      <div className="flex-1 min-h-0 p-3 flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[10.5px] font-mono text-ink-dim">
          <span className="truncate">{selectedPath}</span>
          <span>{loading ? "Loading…" : existsOnDisk ? "Saved" : "New file"}</span>
        </div>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-testid="rule-editor-textarea"
          placeholder="# Agent instructions for this project..."
          className="flex-1 min-h-0 w-full resize-none rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none p-3 font-mono text-[12px] leading-relaxed text-ink placeholder:text-ink-dim"
        />
      </div>

      <div className="shrink-0 px-3 py-2.5 border-t border-line bg-elevated/50 flex items-center justify-between gap-2">
        {existsOnDisk ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="h-8 px-2.5 rounded-lg bg-err/15 border border-err/35 text-err text-[11.5px] font-medium flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          data-testid="rule-save-btn"
          className="h-8 px-3.5 rounded-lg bg-accent-dim text-white text-[12px] font-semibold hover:bg-accent disabled:opacity-50 flex items-center gap-1.5"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? "Saving…" : "Save Rule"}
        </button>
      </div>
    </div>
  );
}

// ==================== SKILLS TAB ====================

function SkillsTab({ projectName }: { projectName: string | null }) {
  const showToast = useIdeStore((s) => s.showToast);
  const [skills, setSkills] = useState<SkillFileRecord[]>([]);
  const [selectedName, setSelectedName] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [newSkillName, setNewSkillName] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    if (!projectName) return;
    setLoading(true);
    try {
      const list = await fetchSkillsConfig(projectName);
      setSkills(list);
      setConfirmDelete(false);
      setSelectedName((cur) => {
        const match = list.find((s) => s.name === cur) ?? list[0];
        if (match) {
          setDraft(match.content);
          return match.name;
        }
        setDraft("");
        return "";
      });
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to load skills");
    } finally {
      setLoading(false);
    }
  }, [projectName, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!projectName) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-ink-muted">
        Select a project to manage agent skills.
      </div>
    );
  }

  const selectSkill = (name: string) => {
    setSelectedName(name);
    setConfirmDelete(false);
    const found = skills.find((s) => s.name === name);
    setDraft(found?.content ?? "");
  };

  const handleCreateSkill = () => {
    const cleaned = newSkillName.trim().replace(/[^a-zA-Z0-9._-]/g, "-");
    if (!cleaned) return;
    setNewSkillName("");
    setSelectedName(cleaned);
    setConfirmDelete(false);
    const existing = skills.find((s) => s.name === cleaned);
    setDraft(
      existing?.content ??
        `---\nname: ${cleaned}\ndescription: Describe when Antigravity should use this skill.\n---\n\n# ${cleaned}\n\nInstructions for the agent...\n`
    );
  };

  const handleSave = async () => {
    if (!selectedName.trim()) return;
    setSaving(true);
    try {
      const saved = await saveSkillConfig(projectName, selectedName, draft);
      setSkills((prev) => {
        const others = prev.filter((s) => s.name !== saved.name);
        return [...others, saved].sort((a, b) => a.name.localeCompare(b.name));
      });
      showToast("ok", `Saved skill ${saved.name}`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to save skill");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedName) return;
    try {
      await deleteSkillConfig(projectName, selectedName);
      setConfirmDelete(false);
      showToast("ok", `Deleted skill ${selectedName}`);
      await load();
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to delete skill");
    }
  };

  const existsOnDisk = skills.some((s) => s.name === selectedName);

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Skill selector & quick create */}
      <div className="shrink-0 p-3 border-b border-line space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {skills.length === 0 && !selectedName && !loading ? (
            <span className="text-[11px] text-ink-dim">
              No skills under .agent/skills/ yet
            </span>
          ) : (
            skills.map((s) => (
              <button
                key={s.name}
                type="button"
                data-testid={`skill-pill-${s.name}`}
                onClick={() => selectSkill(s.name)}
                className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-mono shrink-0 ${
                  selectedName === s.name
                    ? "bg-accent/15 border-accent/40 text-accent"
                    : "bg-canvas border-line text-ink-muted hover:text-ink"
                }`}
              >
                {s.name}
              </button>
            ))
          )}
          {selectedName && !existsOnDisk && (
            <span className="h-7 px-2.5 rounded-lg border bg-accent/15 border-accent/40 text-accent text-[11.5px] font-mono shrink-0 flex items-center">
              {selectedName} *
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newSkillName}
            onChange={(e) => setNewSkillName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateSkill();
            }}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="New skill name (e.g. deploy-check)"
            data-testid="new-skill-input"
            className="flex-1 h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
          />
          <button
            type="button"
            disabled={!newSkillName.trim()}
            onClick={handleCreateSkill}
            data-testid="new-skill-btn"
            className="h-8 px-2.5 rounded-lg bg-elevated border border-line text-[11.5px] font-medium text-accent disabled:opacity-40 shrink-0 flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            New
          </button>
        </div>
      </div>

      {/* Inline Delete Confirm */}
      {confirmDelete && selectedName && (
        <div className="shrink-0 mx-3 mt-2 px-3 py-2 rounded-xl bg-err/10 border border-err/40 flex items-center justify-between gap-2 text-[11.5px] text-err">
          <span className="truncate">Delete skill {selectedName}?</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="h-7 px-2 rounded-lg bg-canvas border border-line text-ink text-[11px]"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="skill-delete-confirm-btn"
              onClick={() => void handleDelete()}
              className="h-7 px-2 rounded-lg bg-err text-[#1e0505] font-semibold text-[11px]"
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Markdown Editor */}
      {selectedName ? (
        <div className="flex-1 min-h-0 p-3 flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[10.5px] font-mono text-ink-dim">
            <span className="truncate">.agent/skills/{selectedName}/SKILL.md</span>
            <span>{loading ? "Loading…" : existsOnDisk ? "Saved" : "New skill"}</span>
          </div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-testid="skill-editor-textarea"
            placeholder="---\nname: my-skill\ndescription: ...\n---"
            className="flex-1 min-h-0 w-full resize-none rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none p-3 font-mono text-[12px] leading-relaxed text-ink placeholder:text-ink-dim"
          />
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[12px] text-ink-muted">
          <Sparkles className="w-6 h-6 text-ink-dim mb-2" />
          <p>Enter a skill name above to create <code className="font-mono">.agent/skills/&lt;name&gt;/SKILL.md</code>.</p>
        </div>
      )}

      <div className="shrink-0 px-3 py-2.5 border-t border-line bg-elevated/50 flex items-center justify-between gap-2">
        {existsOnDisk ? (
          <button
            type="button"
            data-testid="skill-delete-btn"
            onClick={() => setConfirmDelete(true)}
            className="h-8 px-2.5 rounded-lg bg-err/15 border border-err/35 text-err text-[11.5px] font-medium flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          disabled={saving || !selectedName}
          onClick={() => void handleSave()}
          data-testid="skill-save-btn"
          className="h-8 px-3.5 rounded-lg bg-accent-dim text-white text-[12px] font-semibold hover:bg-accent disabled:opacity-50 flex items-center gap-1.5"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? "Saving…" : "Save Skill"}
        </button>
      </div>
    </div>
  );
}

// ==================== MCP TAB ====================

function McpTab() {
  const showToast = useIdeStore((s) => s.showToast);
  const [configPath, setConfigPath] = useState("~/.gemini/config/mcp_config.json");
  const [mcpConfig, setMcpConfig] = useState<McpConfig>({ mcpServers: {} });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState("{\n  \"mcpServers\": {}\n}\n");
  const [rawError, setRawError] = useState<string | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, true>>({});
  const [showAddForm, setShowAddForm] = useState(false);

  // Add / Edit server form state
  const [srvName, setSrvName] = useState("");
  const [srvType, setSrvType] = useState<"stdio" | "http">("stdio");
  const [srvCommand, setSrvCommand] = useState("");
  const [srvArgs, setSrvArgs] = useState("");
  const [srvUrl, setSrvUrl] = useState("");
  const [srvKvList, setSrvKvList] = useState<Array<{ key: string; value: string }>>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchMcpConfig();
      setConfigPath(res.path);
      setMcpConfig(res.config);
      setRawText(`${JSON.stringify(res.config, null, 2)}\n`);
      setRawError(null);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Failed to load MCP config");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const persistConfig = async (next: McpConfig, successMsg = "MCP config saved") => {
    setSaving(true);
    try {
      const res = await saveMcpConfig(next);
      setMcpConfig(res.config);
      setRawText(`${JSON.stringify(res.config, null, 2)}\n`);
      setRawError(null);
      showToast("ok", successMsg);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save MCP config";
      setRawError(msg);
      showToast("err", msg);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = true;
      return next;
    });
  };

  const toggleServerDisabled = (name: string) => {
    const cur = mcpConfig.mcpServers[name];
    if (!cur) return;
    const next: McpConfig = {
      mcpServers: {
        ...mcpConfig.mcpServers,
        [name]: { ...cur, disabled: !cur.disabled },
      },
    };
    void persistConfig(next, `${name} ${cur.disabled ? "enabled" : "disabled"}`);
  };

  const deleteServer = (name: string) => {
    const copy = { ...mcpConfig.mcpServers };
    delete copy[name];
    void persistConfig({ mcpServers: copy }, `Removed ${name}`);
  };

  const submitAddServer = async () => {
    const name = srvName.trim();
    if (!name) return;

    const kvRecord: Record<string, string> = {};
    for (const pair of srvKvList) {
      const k = pair.key.trim();
      if (k) kvRecord[k] = pair.value;
    }

    let entry: McpServerEntry;
    if (srvType === "stdio") {
      const args = srvArgs
        .split(/\s+/)
        .map((a) => a.trim())
        .filter(Boolean);
      entry = {
        command: srvCommand.trim(),
        ...(args.length > 0 ? { args } : {}),
        ...(Object.keys(kvRecord).length > 0 ? { env: kvRecord } : {}),
        disabled: false,
      };
    } else {
      entry = {
        serverUrl: srvUrl.trim(),
        ...(Object.keys(kvRecord).length > 0 ? { headers: kvRecord } : {}),
        disabled: false,
      };
    }

    const ok = await persistConfig(
      { mcpServers: { ...mcpConfig.mcpServers, [name]: entry } },
      `Saved MCP server ${name}`
    );
    if (ok) {
      setShowAddForm(false);
      setSrvName("");
      setSrvCommand("");
      setSrvArgs("");
      setSrvUrl("");
      setSrvKvList([]);
    }
  };

  const saveRawJson = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      setRawError(err instanceof Error ? err.message : "Invalid JSON");
      return;
    }
    await persistConfig(parsed as McpConfig, "Saved raw mcp_config.json");
  };

  const serverEntries = Object.entries(mcpConfig.mcpServers);

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Top strip */}
      <div className="shrink-0 px-3 py-2 border-b border-line flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-mono text-ink-dim truncate" title={configPath}>
          {configPath}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="mcp-raw-toggle"
            onClick={() => {
              if (!rawMode) setRawText(`${JSON.stringify(mcpConfig, null, 2)}\n`);
              setRawError(null);
              setRawMode((v) => !v);
            }}
            className={`h-7 px-2 rounded-lg border text-[11px] font-medium flex items-center gap-1 ${
              rawMode
                ? "bg-accent/15 border-accent/40 text-accent"
                : "bg-canvas border-line text-ink-muted hover:text-ink"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            Raw JSON
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="h-7 w-7 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center"
            aria-label="Reload MCP config"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {rawMode ? (
        <div className="flex flex-col flex-1 min-h-0 p-3 gap-2">
          {rawError && (
            <div className="rounded-lg bg-err/10 border border-err/40 px-2.5 py-1.5 text-[11px] text-err">
              {rawError}
            </div>
          )}
          <textarea
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-testid="mcp-raw-textarea"
            className="flex-1 min-h-0 w-full resize-none rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none p-3 font-mono text-[11.5px] leading-relaxed text-ink"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveRawJson()}
              data-testid="mcp-raw-save-btn"
              className="h-8 px-3.5 rounded-lg bg-accent-dim text-white text-[12px] font-semibold hover:bg-accent disabled:opacity-50 flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Saving…" : "Validate & Save"}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2.5">
          {serverEntries.length === 0 && !loading && !showAddForm && (
            <div className="rounded-xl bg-canvas/70 border border-line px-4 py-6 text-center text-[12px] text-ink-muted">
              No MCP servers configured yet.
            </div>
          )}

          {serverEntries.map(([name, srv]) => {
            const isHttp = Boolean(srv.serverUrl);
            const enabled = !srv.disabled;
            const kvEntries = isHttp ? Object.entries(srv.headers ?? {}) : Object.entries(srv.env ?? {});
            return (
              <div
                key={name}
                data-testid="mcp-server-card"
                className="rounded-xl bg-elevated border border-line p-2.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[12.5px] font-semibold text-ink font-mono truncate">
                        {name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-canvas border border-line text-[9.5px] font-mono text-ink-muted uppercase">
                        {isHttp ? "http" : "stdio"}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-ink-muted break-all mt-0.5">
                      {isHttp ? srv.serverUrl : [srv.command, ...(srv.args ?? [])].join(" ")}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => toggleServerDisabled(name)}
                      className={`h-7 px-2 rounded-lg border text-[10.5px] font-semibold ${
                        enabled
                          ? "bg-ok/15 border-ok/35 text-ok"
                          : "bg-canvas border-line text-ink-dim"
                      }`}
                    >
                      {enabled ? "On" : "Off"}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => deleteServer(name)}
                      className="h-7 w-7 rounded-lg bg-canvas border border-line text-ink-dim hover:text-err flex items-center justify-center"
                      aria-label={`Delete ${name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {kvEntries.length > 0 && (
                  <div className="space-y-1 pt-1 border-t border-line/70">
                    <div className="text-[9.5px] uppercase tracking-wider text-ink-dim">
                      {isHttp ? "Headers" : "Environment"}
                    </div>
                    {kvEntries.map(([k, v]) => {
                      const rk = `${name}:${k}`;
                      const revealed = Boolean(revealedKeys[rk]);
                      return (
                        <div key={k} className="flex items-center justify-between gap-2 text-[11px] font-mono">
                          <span className="text-ink-muted truncate">{k}</span>
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="text-ink truncate max-w-[130px]">
                              {revealed ? v : "••••••••"}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleReveal(rk)}
                              className="p-0.5 text-ink-dim hover:text-ink"
                              aria-label={revealed ? "Mask value" : "Reveal value"}
                            >
                              {revealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {showAddForm ? (
            <div className="rounded-xl bg-elevated border border-accent/40 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-ink">Add MCP Server</span>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="text-ink-dim hover:text-ink"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <input
                type="text"
                value={srvName}
                onChange={(e) => setSrvName(e.target.value)}
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Server name (e.g. filesystem)"
                className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
              />

              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-canvas border border-line">
                {(["stdio", "http"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setSrvType(t)}
                    className={`h-7 rounded text-[11.5px] font-medium uppercase ${
                      srvType === t ? "bg-elevated text-ink" : "text-ink-muted"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              {srvType === "stdio" ? (
                <>
                  <input
                    type="text"
                    value={srvCommand}
                    onChange={(e) => setSrvCommand(e.target.value)}
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder="Command (e.g. npx)"
                    className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                  />
                  <input
                    type="text"
                    value={srvArgs}
                    onChange={(e) => setSrvArgs(e.target.value)}
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder="Args (space-separated, e.g. -y @pkg/server)"
                    className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                  />
                </>
              ) : (
                <input
                  type="url"
                  value={srvUrl}
                  onChange={(e) => setSrvUrl(e.target.value)}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="https://example.com/mcp"
                  className="w-full h-8 px-2.5 rounded-lg bg-canvas border border-line focus:border-accent focus:outline-none text-[12px] font-mono text-ink placeholder:text-ink-dim"
                />
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10.5px] text-ink-dim">
                  <span>{srvType === "stdio" ? "Env Variables" : "HTTP Headers"}</span>
                  <button
                    type="button"
                    onClick={() => setSrvKvList((p) => [...p, { key: "", value: "" }])}
                    className="text-accent hover:underline"
                  >
                    + Add
                  </button>
                </div>
                {srvKvList.map((pair, idx) => (
                  <div key={idx} className="flex items-center gap-1">
                    <input
                      type="text"
                      value={pair.key}
                      onChange={(e) =>
                        setSrvKvList((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x))
                        )
                      }
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder="KEY"
                      className="w-2/5 h-7 px-2 rounded bg-canvas border border-line text-[11px] font-mono text-ink"
                    />
                    <input
                      type="password"
                      value={pair.value}
                      onChange={(e) =>
                        setSrvKvList((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x))
                        )
                      }
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      placeholder="value"
                      className="flex-1 h-7 px-2 rounded bg-canvas border border-line text-[11px] font-mono text-ink"
                    />
                    <button
                      type="button"
                      onClick={() => setSrvKvList((prev) => prev.filter((_, i) => i !== idx))}
                      className="h-7 w-7 text-ink-dim hover:text-err flex items-center justify-center"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {rawError && (
                <div className="rounded-lg bg-err/10 border border-err/40 px-2.5 py-1.5 text-[11px] text-err">
                  {rawError}
                </div>
              )}

              <button
                type="button"
                disabled={saving || !srvName.trim() || (srvType === "stdio" ? !srvCommand.trim() : !srvUrl.trim())}
                onClick={() => void submitAddServer()}
                className="w-full h-8 rounded-lg bg-accent-dim text-white text-[12px] font-semibold hover:bg-accent disabled:opacity-40"
              >
                {saving ? "Saving…" : "Save Server"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-testid="mcp-add-btn"
              onClick={() => {
                setRawError(null);
                setShowAddForm(true);
              }}
              className="w-full h-9 rounded-xl bg-canvas border border-dashed border-line-strong hover:border-accent text-[12px] font-medium text-accent flex items-center justify-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Server
            </button>
          )}
        </div>
      )}
    </div>
  );
}
