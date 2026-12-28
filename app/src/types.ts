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
  toolCall: {
    toolCallId?: string;
    kind?: string;
    status?: string;
    title?: string;
    name?: string;
    rawInput?: Record<string, unknown>;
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
  reason: "user" | "timeout" | "cancel" | "disconnect" | "shutdown";
}

export interface WsEventFrame<TPayload = unknown> {
  kind: "event";
  event_id: number;
  session_id: string;
  type: string;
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

export interface CodeContextChip {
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
