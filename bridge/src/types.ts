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
  fetchedAt: string;
  expiresAt: string;
  data: {
    status: string;
    response: string;
    usage: Record<string, unknown>;
    command: Record<string, unknown>;
  };
}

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
  reason: "user" | "timeout" | "cancel" | "disconnect" | "shutdown";
}
