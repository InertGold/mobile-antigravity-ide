import { z } from "zod";

export const BRIDGE_VERSION = "0.1.0";

export type SessionStatus = "idle" | "running" | "awaiting_approval" | "error";

export type StoredEventType =
  | "agent_thought_chunk"
  | "agent_message_chunk"
  | "tool_call"
  | "tool_call_update"
  | "usage_update"
  | "session_info_update"
  | "session_title_updated"
  | "session_model_update"
  | "session_mode_update"
  | "available_commands_update"
  | "session/request_permission"
  | "permission_resolved"
  | "user_prompt"
  | "session_status"
  | "turn_complete"
  | "turn_error"
  | "checkpoint_created"
  | "session_rewound"
  | string;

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

export const SetSessionModelRequestSchema = z
  .object({
    modelId: z.string().trim().min(1).max(128).optional(),
    baseModelId: z.string().trim().min(1).max(128).optional(),
    effort: z.string().trim().min(1).max(32).nullable().optional(),
  })
  .refine((v) => Boolean(v.modelId || v.baseModelId), {
    message: "Either modelId or baseModelId is required.",
  });

export const ExecutionModeSchema = z.enum(["default", "auto", "always-proceed"]);

export const SetExecutionModeRequestSchema = z.object({
  mode: ExecutionModeSchema,
});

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

export interface StoredEventRow {
  event_id: number;
  session_id: string;
  type: StoredEventType;
  payload_json: string;
  created_at: number;
}

export interface BridgeEvent<TPayload = unknown> {
  event_id: number;
  session_id: string;
  type: StoredEventType;
  payload: TPayload;
  created_at: number;
}

// ---------- REST Schemas ----------

export const ProjectNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, "Project name may only contain letters, numbers, '.', '_', and '-' and must start with an alphanumeric character.")
  .refine((name) => name !== "." && name !== "..", "Invalid project name.");

export const CreateProjectRequestSchema = z.object({
  name: ProjectNameSchema,
});

export const PutFileRequestSchema = z.object({
  projectId: z.string().min(1),
  path: z.string().min(1),
  content: z.string(),
});

export const CreateFileRequestSchema = z.object({
  projectId: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(["file", "dir"]).default("file"),
  content: z.string().optional(),
});

export const RenameFileRequestSchema = z.object({
  projectId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
});

export const DeleteFileRequestSchema = z.object({
  projectId: z.string().min(1),
  path: z.string().min(1),
});

export const GitProjectRefSchema = z.object({
  project: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
}).refine((v) => Boolean(v.project || v.projectId), {
  message: "Either 'project' or 'projectId' is required.",
});

export const GitStageRequestSchema = z.object({
  project: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  paths: z.array(z.string().min(1)).optional(),
  all: z.boolean().optional(),
  action: z.enum(["stage", "unstage"]).default("stage"),
}).refine((v) => Boolean(v.project || v.projectId), {
  message: "Either 'project' or 'projectId' is required.",
}).refine((v) => v.all === true || (Array.isArray(v.paths) && v.paths.length > 0), {
  message: "Provide 'paths' or set 'all: true'.",
});

export const GitCommitRequestSchema = z.object({
  project: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  message: z.string().trim().min(1, "Commit message is required.").max(4000),
}).refine((v) => Boolean(v.project || v.projectId), {
  message: "Either 'project' or 'projectId' is required.",
});

export const GitBranchRequestSchema = z.object({
  project: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Branch name is required.").max(128),
  create: z.boolean().optional().default(false),
}).refine((v) => Boolean(v.project || v.projectId), {
  message: "Either 'project' or 'projectId' is required.",
});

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

export const CreateSessionRequestSchema = z.object({
  projectId: z.string().min(1),
  /** Existing bridge session ID to re-attach/resume via session/resume if disconnected. */
  sessionId: z.string().min(1).optional(),
  /** Raw ACP sessionId to resume via session/resume. */
  resumeAcpSessionId: z.string().min(1).optional(),
});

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
    command: Record<string, unknown>;
  };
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

export const AuthLoginSubmitRequestSchema = z.object({
  loginId: z.string().trim().min(1, "loginId is required.").max(128),
  code: z.string().trim().min(1, "Authorization code is required.").max(4096),
});

export const AuthLoginCancelRequestSchema = z.object({
  loginId: z.string().trim().min(1).max(128).optional(),
});

export type AuthSubmitResponse =
  | { status: "authenticated" }
  | { status: "verification_required"; verificationUrl: string | null; message: string }
  | { status: "error"; message: string };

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

export const StartProcessRequestSchema = z
  .object({
    project: ProjectNameSchema,
    script: z.string().trim().min(1).max(128).optional(),
    command: z.string().trim().min(1).max(1000).optional(),
    label: z.string().trim().min(1).max(64).optional(),
  })
  .refine((v) => Boolean(v.script) !== Boolean(v.command), {
    message: "Provide either 'script' or 'command' (not both).",
  });

// ---------- Phase 1B: Visual Config (.env / Rules / MCP) ----------

export const ALLOWED_ENV_FILES = [".env", ".env.local", ".env.example"] as const;
export type AllowedEnvFile = (typeof ALLOWED_ENV_FILES)[number];
export const AllowedEnvFileSchema = z.enum(ALLOWED_ENV_FILES);

export const EnvEntrySchema = z.object({
  key: z
    .string()
    .trim()
    .min(1, "Key is required.")
    .max(128)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Env key must match [A-Za-z_][A-Za-z0-9_]*. "),
  value: z.string().max(32_768),
  comment: z.string().max(500).optional(),
});

export const PutEnvRequestSchema = z.object({
  project: ProjectNameSchema,
  file: AllowedEnvFileSchema.default(".env"),
  entries: z.array(EnvEntrySchema).max(500),
});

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

export const PutRuleRequestSchema = z.object({
  project: ProjectNameSchema,
  path: z.string().trim().min(1).max(160),
  content: z.string().max(262_144),
});

export const DeleteRuleRequestSchema = z.object({
  project: ProjectNameSchema,
  path: z.string().trim().min(1).max(160),
});

export interface RuleFileRecord {
  path: string;
  name: string;
  content: string;
  size: number;
  modifiedAt: string;
}

// ---------- v1.1: Skills, Artifacts & Preview Runtime Error Capture ----------

export const SkillNameSchema = z
  .string()
  .trim()
  .min(1, "Skill name is required.")
  .max(64)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    "Skill name may only contain letters, numbers, '.', '_', and '-'."
  )
  .refine((n) => n !== "." && n !== "..", "Invalid skill name.");

export const PutSkillRequestSchema = z.object({
  project: ProjectNameSchema,
  name: SkillNameSchema,
  content: z.string().max(262_144),
});

export const DeleteSkillRequestSchema = z.object({
  project: ProjectNameSchema,
  name: SkillNameSchema,
});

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

export const PreviewErrorInputSchema = z.object({
  kind: z.enum(["error", "unhandledrejection", "fetch"]).default("error"),
  message: z.string().min(1).max(2000),
  stack: z.string().max(8000).optional(),
  url: z.string().max(1000).optional(),
  status: z.number().int().min(0).max(999).optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
});

export interface PreviewErrorRecord {
  id: number;
  kind: "error" | "unhandledrejection" | "fetch";
  message: string;
  stack?: string;
  url?: string;
  status?: number;
  timestamp: string;
}

export const McpServerNameSchema = z
  .string()
  .trim()
  .min(1, "Server name is required.")
  .max(64)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    "Server name may only contain letters, numbers, '.', '_', and '-'."
  );

export const McpServerEntrySchema = z
  .object({
    command: z.string().trim().min(1).max(512).optional(),
    args: z.array(z.string().max(1024)).max(128).optional(),
    env: z.record(z.string().min(1).max(128), z.string().max(32_768)).optional(),
    serverUrl: z
      .string()
      .trim()
      .url("serverUrl must be a valid URL.")
      .refine(
        (u) => u.startsWith("http://") || u.startsWith("https://"),
        "serverUrl must start with http:// or https://."
      )
      .optional(),
    headers: z.record(z.string().min(1).max(128), z.string().max(8192)).optional(),
    disabled: z.boolean().optional(),
  })
  .strict()
  .refine((entry) => Boolean(entry.command) !== Boolean(entry.serverUrl), {
    message: "Each MCP server must define either 'command' (stdio) or 'serverUrl' (http), not both.",
  });

export const McpConfigSchema = z
  .object({
    mcpServers: z.record(McpServerNameSchema, McpServerEntrySchema),
  })
  .strict();

export type McpServerEntry = z.infer<typeof McpServerEntrySchema>;
export type McpConfig = z.infer<typeof McpConfigSchema>;

export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  size?: number;
  modifiedAt?: string;
}

export interface EventsPageResponse {
  sessionId: string;
  after: number;
  events: BridgeEvent[];
  latestEventId: number;
  hasMore: boolean;
}

// ---------- WebSocket Protocol ----------

export const WsPromptMessageSchema = z.object({
  type: z.literal("prompt"),
  text: z.string().min(1).max(200_000),
});

export const WsPermissionResponseMessageSchema = z.object({
  type: z.literal("permission_response"),
  requestId: z.string().min(1),
  optionId: z.string().min(1),
});

export const WsCancelMessageSchema = z.object({
  type: z.literal("cancel"),
});

export const WsPingMessageSchema = z.object({
  type: z.literal("ping"),
});

export const WsClientMessageSchema = z.discriminatedUnion("type", [
  WsPromptMessageSchema,
  WsPermissionResponseMessageSchema,
  WsCancelMessageSchema,
  WsPingMessageSchema,
]);

export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;

export interface WsEventFrame<TPayload = unknown> {
  kind: "event";
  event_id: number;
  session_id: string;
  type: StoredEventType;
  payload: TPayload;
  created_at: number;
}

export interface WsReplayCompleteFrame {
  kind: "replay_complete";
  sessionId: string;
  lastEventId: number;
  latestEventId: number;
  replayedCount: number;
  status: SessionStatus;
  pendingPermissionRequestIds: string[];
  pendingPermissions: PermissionRequestPayload[];
  model?: ActiveModelInfo | null;
  executionMode?: ExecutionMode;
}

export interface SessionStateResponse {
  session: SessionRecord;
  status: SessionStatus;
  latestEventId: number;
  pendingPermissions: PermissionRequestPayload[];
  model: ActiveModelInfo;
  executionMode: ExecutionMode;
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

export interface PermissionRequestPayload {
  requestId: string;
  acpRequestId: string | number | null;
  sessionId: string;
  acpSessionId: string;
  toolCallId?: string | null;
  title?: string | null;
  command?: string | null;
  isDaemon?: boolean;
  toolCall: unknown;
  options: Array<{
    optionId: string;
    name: string;
    kind: string;
    _meta?: Record<string, unknown> | null;
  }>;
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
