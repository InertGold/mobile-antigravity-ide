export type TabId = "chat" | "code" | "diffs";
export type DiffSubTab = "diffs" | "preview";
export type WsConnState = "connected" | "ready" | "reconnecting" | "offline";
export type SessionStatus = "idle" | "running" | "awaiting_approval" | "error";

export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  created_at: number;
  last_opened_at: number;
}

export interface SessionRecord {
  id: string;
  project_id: string;
  acp_session_id: string | null;
  title: string | null;
  status: SessionStatus;
  created_at: number;
  updated_at: number;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  size?: number;
  modifiedAt?: string;
}

export interface FileReadResponse {
  projectId: string;
  path: string;
  content: string;
  size: number;
  modifiedAt: string;
}

export interface FileWriteResponse {
  projectId: string;
  path: string;
  size: number;
  modifiedAt: string;
}

export interface HealthResponse {
  ok: true;
  status: "ok";
  bridgeVersion: string;
  bunVersion: string;
  uptimeSeconds: number;
  memory: {
    rssBytes: number;
    rssMiB: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  authenticated: boolean;
  activeSessions: number;
  runningTurns: number;
  totalSessions: number;
  timestamp: string;
}

export interface UsageBucket {
  id?: string;
  name?: string;
  description?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

export interface UsageGroup {
  name?: string;
  description?: string;
  buckets?: UsageBucket[];
}

export interface UsageResponse {
  cached: boolean;
  stale?: boolean;
  staleReason?: string;
  fetchedAt: string;
  expiresAt: string;
  data: {
    status: string;
    response: string;
    usage: Record<string, unknown>;
    command: {
      name?: string;
      data?: {
        description?: string;
        groups?: UsageGroup[];
      };
    };
  };
}

export interface BridgeEvent<TPayload = unknown> {
  event_id: number;
  session_id: string;
  type: string;
  payload: TPayload;
  created_at: number;
}

export interface EventsPageResponse {
  sessionId: string;
  after: number;
  events: BridgeEvent[];
  latestEventId: number;
  hasMore: boolean;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
  _meta?: Record<string, unknown> | null;
}

export interface PermissionRequestPayload {
  requestId: string;
  acpRequestId: string | number | null;
  sessionId: string;
  acpSessionId: string;
  toolCallId?: string | null;
  title?: string | null;
  command?: string | null;
  isDaemon?: boolean;
  toolCall: {
    toolCallId?: string;
    kind?: string;
    status?: string;
    title?: string;
    name?: string;
    rawInput?: Record<string, unknown> | string;
  } | null;
  options: PermissionOption[];
  _meta?: Record<string, unknown> | null;
  expiresAt: string;
  rawParams: unknown;
}

export interface PermissionResolvedPayload {
  requestId: string;
  acpRequestId: string | number | null;
  outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
  selectedKind?: string | null;
  reason: "user" | "timeout" | "cancel" | "disconnect" | "shutdown" | "auto_approved";
  autoApproved?: boolean;
  safetyReason?: string | null;
  title?: string | null;
  command?: string | null;
}

export interface WsEventFrame<TPayload = unknown> {
  kind: "event";
  event_id: number;
  session_id: string;
  type: string;
  payload: TPayload;
  created_at: number;
}

export type ExecutionMode = "default" | "auto" | "always-proceed";

export interface EffortOption {
  value: string;
  label: string;
}

export interface ModelGroup {
  id: string;
  name: string;
  efforts: EffortOption[];
  variantIds?: Record<string, string>;
}

export interface ModelOption {
  id: string;
  name: string;
  family: string;
  effort: string | null;
}

export interface ActiveModelInfo {
  id: string | null;
  baseId?: string | null;
  label: string;
  family: string | null;
  effort: string | null;
  effortValue?: string | null;
}

export interface WsReplayCompleteFrame {
  kind: "replay_complete";
  sessionId: string;
  lastEventId: number;
  latestEventId: number;
  replayedCount: number;
  status: SessionStatus;
  pendingPermissionRequestIds: string[];
  pendingPermissions?: PermissionRequestPayload[];
  model?: ActiveModelInfo | null;
  executionMode?: ExecutionMode;
}

export interface SessionStateResponse {
  session: SessionRecord;
  status: SessionStatus;
  latestEventId: number;
  pendingPermissions: PermissionRequestPayload[];
  model?: ActiveModelInfo;
  executionMode?: ExecutionMode;
}

export interface WsErrorFrame {
  kind: "error";
  code: string;
  message: string;
}

export interface WsPongFrame {
  kind: "pong";
  ts: number;
}

export type WsServerFrame =
  | WsEventFrame
  | WsReplayCompleteFrame
  | WsErrorFrame
  | WsPongFrame;

export interface CodeContextChip {
  kind?: "code" | "process_error" | "browser_error";
  title?: string;
  filePath: string;
  startLine: number;
  endLine: number;
  snippet: string;
}

export interface FileDiffItem {
  id: string;
  toolCallId: string;
  path: string;
  oldText: string;
  newText: string;
  title?: string;
  timestamp: number;
  eventId: number;
}

export interface CheckpointRecord {
  checkpointId: string;
  sessionId: string;
  project: string;
  projectId: string;
  commitHash: string;
  promptPreview: string;
  createdAt: number;
}

export interface CheckpointPreviewFile {
  path: string;
  action: "modify" | "restore" | "delete";
}

export interface CheckpointPreviewResponse {
  checkpointId: string;
  sessionId: string;
  project: string;
  commitHash: string;
  promptPreview: string;
  createdAt: number;
  files: CheckpointPreviewFile[];
  summary: {
    modify: number;
    restore: number;
    delete: number;
  };
}

export interface SessionRewoundPayload {
  checkpointId: string;
  sessionId: string;
  project: string;
  commitHash: string;
  promptPreview: string;
  modifiedFiles: string[];
  restoredFiles: string[];
  deletedFiles: string[];
  rewoundAt: number;
}

export interface GitFileStatus {
  path: string;
  status: string;
  oldPath?: string;
  sensitive?: boolean;
}

export interface GitStatusResponse {
  project: string;
  projectId: string;
  initialized: boolean;
  branch: string | null;
  detached: boolean;
  branches: string[];
  staged: GitFileStatus[];
  unstaged: GitFileStatus[];
  untracked: GitFileStatus[];
  ahead: number;
  behind: number;
  hasRemote: boolean;
  dirtyCount: number;
}

export interface GitDiffResponse {
  project: string;
  projectId: string;
  path: string | null;
  staged: boolean;
  unifiedDiff: string;
  oldText: string;
  newText: string;
  truncated: boolean;
}

// ---------- Phase 1B: Dev Server & Process Manager ----------

export type ManagedProcessStatus = "running" | "stopped" | "exited" | "failed";

export interface ProcessLogEntry {
  seq: number;
  ts: string;
  stream: "stdout" | "stderr";
  line: string;
}

export interface ManagedProcessInfo {
  id: string;
  project: string;
  label: string;
  command: string;
  script?: string;
  pid: number;
  status: ManagedProcessStatus;
  startedAt: string;
  exitedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  rssMiB: number;
  detectedPorts: number[];
}

export interface ProcessScriptSuggestion {
  name: string;
  command: string;
  source: "package.json" | "stack";
  hint?: string;
}

export interface ProcessScriptsResponse {
  project: string;
  hasPackageJson: boolean;
  stackHints: string[];
  scripts: ProcessScriptSuggestion[];
}

// ---------- Phase 1B: Visual Config (.env / Rules / MCP) ----------

export type ConfigTabId = "model" | "env" | "rules" | "skills" | "mcp";
export type AllowedEnvFile = ".env" | ".env.local" | ".env.example";

export interface EnvEntry {
  key: string;
  value: string;
  comment?: string;
}

export interface EnvConfigResponse {
  project: string;
  file: AllowedEnvFile;
  exists: boolean;
  gitignored: boolean;
  entries: EnvEntry[];
}

export interface RuleFileRecord {
  path: string;
  name: string;
  content: string;
  size: number;
  modifiedAt: string;
}

export interface SkillFileRecord {
  name: string;
  path: string;
  description?: string;
  content: string;
  size: number;
  modifiedAt: string;
}

export interface ArtifactRecord {
  path: string;
  name: string;
  source: "artifact" | "docs" | "root";
  kind: "markdown" | "mermaid";
  size: number;
  modifiedAt: string;
}

export interface ArtifactContentResponse {
  project: string;
  path: string;
  name: string;
  kind: "markdown" | "mermaid";
  content: string;
  size: number;
  modifiedAt: string;
}

export interface PreviewErrorRecord {
  id: number;
  kind: "error" | "unhandledrejection" | "fetch";
  message: string;
  stack?: string;
  url?: string;
  status?: number;
  timestamp: string;
}

export interface McpServerEntry {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  serverUrl?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

export interface McpConfig {
  mcpServers: Record<string, McpServerEntry>;
}

export interface McpConfigResponse {
  path: string;
  exists: boolean;
  config: McpConfig;
}

// ---------- Phase 1C: In-App Headless `agy login --no-browser` ----------

export type AuthFlowState = "starting" | "awaiting_code" | "submitting";

export interface AuthPendingLoginInfo {
  loginId: string;
  authUrl: string;
  state: AuthFlowState;
  createdAt: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  pendingLogin: AuthPendingLoginInfo | null;
}

export interface AuthStartLoginResponse {
  loginId: string;
  authUrl: string;
}

export type AuthSubmitLoginResponse =
  | { status: "authenticated" }
  | { status: "verification_required"; verificationUrl: string | null; message: string }
  | { status: "error"; message: string };
