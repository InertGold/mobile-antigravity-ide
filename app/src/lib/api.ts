import type {
  AllowedEnvFile,
  ArtifactContentResponse,
  ArtifactRecord,
  AuthStartLoginResponse,
  AuthStatusResponse,
  AuthSubmitLoginResponse,
  CheckpointPreviewResponse,
  CheckpointRecord,
  EnvConfigResponse,
  EnvEntry,
  EventsPageResponse,
  FileEntry,
  FileReadResponse,
  FileWriteResponse,
  GitDiffResponse,
  GitStatusResponse,
  HealthResponse,
  ManagedProcessInfo,
  McpConfig,
  McpConfigResponse,
  ActiveModelInfo,
  ExecutionMode,
  ModelGroup,
  ModelOption,
  PreviewErrorRecord,
  ProcessLogEntry,
  ProcessScriptsResponse,
  ProjectRecord,
  RuleFileRecord,
  SessionRecord,
  SessionRewoundPayload,
  SessionStateResponse,
  SkillFileRecord,
  UsageResponse,
} from "../types.ts";

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const message =
      (typeof data?.error === "string" && data.error) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export async function fetchUsage(): Promise<UsageResponse> {
  return requestJson<UsageResponse>("/api/usage");
}

// ---------- Phase 1C: In-App Auth Flow ----------

export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  return requestJson<AuthStatusResponse>("/api/auth/status");
}

export async function startAuthLogin(): Promise<AuthStartLoginResponse> {
  return requestJson<AuthStartLoginResponse>("/api/auth/login/start", {
    method: "POST",
  });
}

export async function submitAuthCode(
  loginId: string,
  code: string
): Promise<AuthSubmitLoginResponse> {
  return requestJson<AuthSubmitLoginResponse>("/api/auth/login/submit", {
    method: "POST",
    body: JSON.stringify({ loginId, code }),
  });
}

export async function cancelAuthLogin(
  loginId?: string
): Promise<{ ok: true; cancelled: boolean }> {
  return requestJson<{ ok: true; cancelled: boolean }>("/api/auth/login/cancel", {
    method: "POST",
    body: JSON.stringify(loginId ? { loginId } : {}),
  });
}

export async function fetchProjects(): Promise<ProjectRecord[]> {
  const res = await requestJson<{ projects: ProjectRecord[] }>("/api/projects");
  return res.projects;
}

export async function createProject(name: string): Promise<ProjectRecord> {
  const res = await requestJson<{ project: ProjectRecord }>("/api/projects", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return res.project;
}

export async function deleteProjectApi(
  name: string
): Promise<{ ok: true; deleted: string; stoppedProcesses: number }> {
  return requestJson(`/api/projects/${encodeURIComponent(name)}`, {
    method: "DELETE",
  });
}

export function getProjectArchiveUrl(name: string): string {
  return `/api/projects/${encodeURIComponent(name)}/archive`;
}

export async function sendKeepalive(): Promise<void> {
  try {
    await fetch("/api/keepalive", { method: "POST", keepalive: true });
  } catch {
    // Ignore transient network hiccups during background keepalive
  }
}

export async function fetchFiles(
  projectId: string,
  depth = 5
): Promise<FileEntry[]> {
  const params = new URLSearchParams({
    projectId,
    depth: String(depth),
  });
  const res = await requestJson<{ entries: FileEntry[] }>(`/api/files?${params}`);
  return res.entries;
}

export async function fetchFile(
  projectId: string,
  path: string
): Promise<FileReadResponse> {
  const params = new URLSearchParams({ projectId, path });
  return requestJson<FileReadResponse>(`/api/file?${params}`);
}

export async function saveFile(
  projectId: string,
  path: string,
  content: string
): Promise<FileWriteResponse> {
  return requestJson<FileWriteResponse>("/api/file", {
    method: "PUT",
    body: JSON.stringify({ projectId, path, content }),
  });
}

export async function createFileEntry(
  projectId: string,
  path: string,
  kind: "file" | "dir",
  content = ""
): Promise<{ projectId: string; path: string; kind: "file" | "dir"; size: number; modifiedAt: string }> {
  return requestJson("/api/file/create", {
    method: "POST",
    body: JSON.stringify({ projectId, path, kind, ...(kind === "file" ? { content } : {}) }),
  });
}

export async function renameFileEntry(
  projectId: string,
  from: string,
  to: string
): Promise<{ projectId: string; from: string; to: string }> {
  return requestJson("/api/file/rename", {
    method: "POST",
    body: JSON.stringify({ projectId, from, to }),
  });
}

export async function deleteFileEntry(
  projectId: string,
  path: string
): Promise<{ projectId: string; path: string; deleted: boolean }> {
  const params = new URLSearchParams({ projectId, path });
  return requestJson(`/api/file?${params}`, { method: "DELETE" });
}

export async function fetchCheckpoints(sessionId: string): Promise<CheckpointRecord[]> {
  const res = await requestJson<{ checkpoints: CheckpointRecord[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`
  );
  return res.checkpoints;
}

export async function fetchCheckpointPreview(
  sessionId: string,
  checkpointId: string
): Promise<CheckpointPreviewResponse> {
  return requestJson<CheckpointPreviewResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(checkpointId)}/preview`
  );
}

export async function rewindToCheckpoint(
  sessionId: string,
  checkpointId: string
): Promise<{ ok: true; rewound: SessionRewoundPayload }> {
  return requestJson<{ ok: true; rewound: SessionRewoundPayload }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/rewind/${encodeURIComponent(checkpointId)}`,
    { method: "POST" }
  );
}

export async function fetchGitStatus(projectName: string): Promise<GitStatusResponse> {
  const params = new URLSearchParams({ project: projectName });
  return requestJson<GitStatusResponse>(`/api/git/status?${params}`);
}

export async function initGitRepo(
  projectName: string
): Promise<{ initialized: true; createdGitignore: boolean; status: GitStatusResponse }> {
  return requestJson("/api/git/init", {
    method: "POST",
    body: JSON.stringify({ project: projectName }),
  });
}

export async function fetchGitDiff(
  projectName: string,
  path?: string,
  staged?: boolean
): Promise<GitDiffResponse> {
  const params = new URLSearchParams({ project: projectName });
  if (path) params.set("path", path);
  if (typeof staged === "boolean") params.set("staged", String(staged));
  return requestJson<GitDiffResponse>(`/api/git/diff?${params}`);
}

export async function gitStage(
  projectName: string,
  input: { paths?: string[]; all?: boolean; action: "stage" | "unstage" }
): Promise<{ ok: true; status: GitStatusResponse }> {
  return requestJson("/api/git/stage", {
    method: "POST",
    body: JSON.stringify({ project: projectName, ...input }),
  });
}

export async function gitCommit(
  projectName: string,
  message: string
): Promise<{ ok: true; commitHash: string; message: string; status: GitStatusResponse }> {
  return requestJson("/api/git/commit", {
    method: "POST",
    body: JSON.stringify({ project: projectName, message }),
  });
}

export async function gitBranch(
  projectName: string,
  name: string,
  create = false
): Promise<{ ok: true; branch: string; status: GitStatusResponse }> {
  return requestJson("/api/git/branch", {
    method: "POST",
    body: JSON.stringify({ project: projectName, name, create }),
  });
}

export async function gitPush(
  projectName: string
): Promise<{ ok: true; output: string; status: GitStatusResponse }> {
  return requestJson("/api/git/push", {
    method: "POST",
    body: JSON.stringify({ project: projectName }),
  });
}

export async function gitPull(
  projectName: string
): Promise<{ ok: true; output: string; status: GitStatusResponse }> {
  return requestJson("/api/git/pull", {
    method: "POST",
    body: JSON.stringify({ project: projectName }),
  });
}

// ---------- Phase 1B: Processes & Visual Config ----------

export async function fetchProcessScripts(projectName: string): Promise<ProcessScriptsResponse> {
  const params = new URLSearchParams({ project: projectName });
  return requestJson<ProcessScriptsResponse>(`/api/processes/scripts?${params}`);
}

export async function fetchProcesses(projectName?: string): Promise<ManagedProcessInfo[]> {
  const url = projectName
    ? `/api/processes?${new URLSearchParams({ project: projectName })}`
    : "/api/processes";
  const res = await requestJson<{ processes: ManagedProcessInfo[] }>(url);
  return res.processes;
}

export async function startProcess(input: {
  project: string;
  script?: string;
  command?: string;
  label?: string;
}): Promise<ManagedProcessInfo> {
  const res = await requestJson<{ process: ManagedProcessInfo }>("/api/processes/start", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return res.process;
}

export async function stopProcess(id: string): Promise<ManagedProcessInfo> {
  const res = await requestJson<{ ok: true; process: ManagedProcessInfo }>(
    `/api/processes/${encodeURIComponent(id)}/stop`,
    { method: "POST" }
  );
  return res.process;
}

export async function restartProcess(id: string): Promise<ManagedProcessInfo> {
  const res = await requestJson<{ ok: true; process: ManagedProcessInfo }>(
    `/api/processes/${encodeURIComponent(id)}/restart`,
    { method: "POST" }
  );
  return res.process;
}

export async function fetchProcessLogs(
  id: string,
  tail = 200
): Promise<{ id: string; status: string; logs: ProcessLogEntry[]; detectedPorts: number[] }> {
  const params = new URLSearchParams({ tail: String(tail) });
  return requestJson(`/api/processes/${encodeURIComponent(id)}/logs?${params}`);
}

export async function fetchEnvConfig(
  projectName: string,
  file: AllowedEnvFile
): Promise<EnvConfigResponse> {
  const params = new URLSearchParams({ project: projectName, file });
  return requestJson<EnvConfigResponse>(`/api/config/env?${params}`);
}

export async function saveEnvConfig(
  projectName: string,
  file: AllowedEnvFile,
  entries: EnvEntry[]
): Promise<EnvConfigResponse & { ok: true }> {
  return requestJson("/api/config/env", {
    method: "PUT",
    body: JSON.stringify({ project: projectName, file, entries }),
  });
}

export async function fetchRulesConfig(projectName: string): Promise<RuleFileRecord[]> {
  const params = new URLSearchParams({ project: projectName });
  const res = await requestJson<{ rules: RuleFileRecord[] }>(`/api/config/rules?${params}`);
  return res.rules;
}

export async function saveRuleConfig(
  projectName: string,
  path: string,
  content: string
): Promise<RuleFileRecord> {
  const res = await requestJson<{ ok: true; rule: RuleFileRecord }>("/api/config/rules", {
    method: "PUT",
    body: JSON.stringify({ project: projectName, path, content }),
  });
  return res.rule;
}

export async function deleteRuleConfig(
  projectName: string,
  path: string
): Promise<{ ok: true; path: string; deleted: true }> {
  const params = new URLSearchParams({ project: projectName, path });
  return requestJson(`/api/config/rules?${params}`, { method: "DELETE" });
}

export async function fetchMcpConfig(): Promise<McpConfigResponse> {
  return requestJson<McpConfigResponse>("/api/config/mcp");
}

export async function saveMcpConfig(
  config: McpConfig
): Promise<{ ok: true; path: string; config: McpConfig }> {
  return requestJson("/api/config/mcp", {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

// ---------- v1.1: Skills, Artifacts & Preview Runtime Errors ----------

export async function fetchSkillsConfig(projectName: string): Promise<SkillFileRecord[]> {
  const params = new URLSearchParams({ project: projectName });
  const res = await requestJson<{ skills: SkillFileRecord[] }>(`/api/config/skills?${params}`);
  return res.skills;
}

export async function saveSkillConfig(
  projectName: string,
  name: string,
  content: string
): Promise<SkillFileRecord> {
  const res = await requestJson<{ ok: true; skill: SkillFileRecord }>("/api/config/skills", {
    method: "PUT",
    body: JSON.stringify({ project: projectName, name, content }),
  });
  return res.skill;
}

export async function deleteSkillConfig(
  projectName: string,
  name: string
): Promise<{ ok: true; name: string; deleted: true }> {
  const params = new URLSearchParams({ project: projectName, name });
  return requestJson(`/api/config/skills?${params}`, { method: "DELETE" });
}

export async function fetchArtifacts(projectName: string): Promise<ArtifactRecord[]> {
  const params = new URLSearchParams({ project: projectName });
  const res = await requestJson<{ artifacts: ArtifactRecord[] }>(`/api/artifacts?${params}`);
  return res.artifacts;
}

export async function fetchArtifactContent(
  projectName: string,
  path: string
): Promise<ArtifactContentResponse> {
  const params = new URLSearchParams({ project: projectName, path });
  return requestJson<ArtifactContentResponse>(`/api/artifacts/content?${params}`);
}

export async function fetchPreviewErrors(
  projectName: string
): Promise<{ project: string; errors: PreviewErrorRecord[]; count: number }> {
  const params = new URLSearchParams({ project: projectName });
  return requestJson(`/api/preview/errors?${params}`);
}

export async function clearPreviewErrors(
  projectName: string
): Promise<{ ok: true; project: string; cleared: number }> {
  const params = new URLSearchParams({ project: projectName });
  return requestJson(`/api/preview/errors?${params}`, { method: "DELETE" });
}

export async function fetchPreviewPorts(): Promise<number[]> {
  const res = await requestJson<{ ports: number[] }>("/api/preview/ports");
  return Array.isArray(res.ports) ? res.ports : [];
}

export async function fetchModels(
  sessionId?: string
): Promise<{
  activeModel: ActiveModelInfo | null;
  models: ModelOption[];
  modelGroups?: ModelGroup[];
  executionMode?: ExecutionMode;
}> {
  const url = sessionId
    ? `/api/models?${new URLSearchParams({ sessionId })}`
    : "/api/models";
  return requestJson<{
    activeModel: ActiveModelInfo | null;
    models: ModelOption[];
    modelGroups?: ModelGroup[];
    executionMode?: ExecutionMode;
  }>(url);
}

export async function setSessionModel(
  sessionId: string,
  selection: { modelId?: string; baseModelId?: string; effort?: string | null }
): Promise<{ ok: true; model: ActiveModelInfo; modelGroups?: ModelGroup[] }> {
  return requestJson<{ ok: true; model: ActiveModelInfo; modelGroups?: ModelGroup[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/model`,
    {
      method: "PUT",
      body: JSON.stringify(selection),
    }
  );
}

export async function setPreferredModel(
  selection: { modelId?: string; baseModelId?: string; effort?: string | null }
): Promise<{ ok: true; model: ActiveModelInfo; modelGroups?: ModelGroup[] }> {
  return requestJson<{ ok: true; model: ActiveModelInfo; modelGroups?: ModelGroup[] }>(
    "/api/preferences/model",
    {
      method: "PUT",
      body: JSON.stringify(selection),
    }
  );
}

export async function setExecutionModeApi(
  mode: ExecutionMode,
  sessionId?: string | null
): Promise<{ ok: true; executionMode: ExecutionMode }> {
  const url = sessionId
    ? `/api/sessions/${encodeURIComponent(sessionId)}/mode`
    : "/api/preferences/mode";
  return requestJson<{ ok: true; executionMode: ExecutionMode }>(url, {
    method: "PUT",
    body: JSON.stringify({ mode }),
  });
}

export async function fetchSessions(projectId?: string): Promise<SessionRecord[]> {
  const url = projectId
    ? `/api/sessions?${new URLSearchParams({ projectId })}`
    : "/api/sessions";
  const res = await requestJson<{ sessions: SessionRecord[] }>(url);
  return res.sessions;
}

export async function createOrResumeSession(input: {
  projectId: string;
  sessionId?: string;
}): Promise<SessionRecord> {
  const res = await requestJson<{ session: SessionRecord }>("/api/sessions", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return res.session;
}

export async function fetchSessionState(
  sessionId: string
): Promise<SessionStateResponse> {
  return requestJson<SessionStateResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}`
  );
}

export async function fetchSessionEvents(
  sessionId: string,
  after = 0,
  limit = 500
): Promise<EventsPageResponse> {
  const params = new URLSearchParams({
    after: String(after),
    limit: String(limit),
  });
  return requestJson<EventsPageResponse>(`/api/sessions/${sessionId}/events?${params}`);
}

export function buildWsUrl(sessionId: string, lastEventId: number): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const params = new URLSearchParams({
    sessionId,
    last_event_id: String(Math.max(0, Math.floor(lastEventId))),
  });
  return `${proto}//${window.location.host}/ws?${params}`;
}

export interface ParsedQuota {
  fiveHourPct: number | null;
  weeklyPct: number | null;
  fiveHourReset: string | null;
  weeklyReset: string | null;
}

export function parseQuotaFromUsage(usage: UsageResponse | null): ParsedQuota {
  if (!usage) {
    return { fiveHourPct: null, weeklyPct: null, fiveHourReset: null, weeklyReset: null };
  }

  let fiveHourPct: number | null = null;
  let weeklyPct: number | null = null;
  let fiveHourReset: string | null = null;
  let weeklyReset: string | null = null;

  const groups = usage.data?.command?.data?.groups;
  if (Array.isArray(groups)) {
    for (const group of groups) {
      const buckets = group.buckets;
      if (!Array.isArray(buckets)) continue;
      for (const bucket of buckets) {
        const frac = bucket.remaining_fraction;
        const pct = typeof frac === "number" ? Math.round(frac * 100) : null;
        if (bucket.window === "5h" && fiveHourPct === null && pct !== null) {
          fiveHourPct = pct;
          fiveHourReset = bucket.reset_time ?? null;
        } else if (bucket.window === "weekly" && weeklyPct === null && pct !== null) {
          weeklyPct = pct;
          weeklyReset = bucket.reset_time ?? null;
        }
      }
    }
  }

  // Fallback regex over TSV response line if structured groups are absent
  if (fiveHourPct === null || weeklyPct === null) {
    const text = usage.data?.response ?? "";
    for (const line of text.split("\n")) {
      const parts = line.split("\t");
      const label = (parts[1] ?? "").toLowerCase();
      const pctMatch = /(\d+)%/.exec(parts[2] ?? "");
      if (!pctMatch?.[1]) continue;
      const pct = Number.parseInt(pctMatch[1], 10);
      if (label.includes("five hour") && fiveHourPct === null) {
        fiveHourPct = pct;
        fiveHourReset = parts[3]?.trim() || null;
      } else if (label.includes("weekly") && weeklyPct === null) {
        weeklyPct = pct;
        weeklyReset = parts[3]?.trim() || null;
      }
    }
  }

  return { fiveHourPct, weeklyPct, fiveHourReset, weeklyReset };
}
