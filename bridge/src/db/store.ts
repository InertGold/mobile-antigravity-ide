import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  BridgeEvent,
  CheckpointRecord,
  ProjectRecord,
  SessionRecord,
  SessionStatus,
  StoredEventRow,
  StoredEventType,
} from "../types.ts";

interface StoredCheckpointRow {
  checkpoint_id: string;
  session_id: string;
  project: string;
  project_id: string;
  commit_hash: string;
  prompt_preview: string;
  created_at: number;
}

const GENERIC_SESSION_TITLE_RE = /^session\s+[0-9a-f]{4,}$/i;

export function isGenericChatTitle(title: string | null | undefined): boolean {
  const trimmed = title?.trim();
  if (!trimmed) return true;
  if (/^new chat$/i.test(trimmed)) return true;
  return GENERIC_SESSION_TITLE_RE.test(trimmed);
}

/**
 * Derives a compact chat thread title from the user's first prompt.
 * Takes the first non-empty line, collapses whitespace, and trims cleanly with "…".
 */
export function deriveChatTitle(rawText: string, maxLen = 38): string {
  const lines = rawText.split(/\r?\n/);
  let firstLine = "";
  for (const line of lines) {
    const cleaned = line
      .replace(/^\s*#+\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    firstLine = cleaned;
    break;
  }
  if (!firstLine) return "";
  if (firstLine.length <= maxLen) return firstLine;
  const slice = firstLine.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 18 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:\-]+$/, "").trim()}…`;
}

export class EventStore {
  readonly db: Database;

  private readonly stmtInsertProject;
  private readonly stmtTouchProject;
  private readonly stmtGetProjectById;
  private readonly stmtGetProjectByPath;
  private readonly stmtListProjects;
  private readonly stmtDeleteCheckpointsBySession;
  private readonly stmtDeleteEventsBySession;
  private readonly stmtDeleteCheckpointsByProject;
  private readonly stmtDeleteSessionsByProject;
  private readonly stmtDeleteProject;

  private readonly stmtInsertSession;
  private readonly stmtGetSessionById;
  private readonly stmtGetSessionByAcpId;
  private readonly stmtListSessions;
  private readonly stmtListSessionsByProject;
  private readonly stmtUpdateSessionStatus;
  private readonly stmtUpdateSessionAcpId;
  private readonly stmtUpdateSessionTitle;
  private readonly stmtCountSessions;

  private readonly stmtInsertEvent;
  private readonly stmtGetEventsAfter;
  private readonly stmtGetEventsAfterLimit;
  private readonly stmtGetLatestEventId;

  private readonly stmtInsertCheckpoint;
  private readonly stmtListCheckpointsBySession;
  private readonly stmtGetCheckpoint;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });

    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_opened_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        acp_session_id TEXT,
        title TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      CREATE TABLE IF NOT EXISTS events (
        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE INDEX IF NOT EXISTS idx_events_session_seq ON events(session_id, event_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at);

      CREATE TABLE IF NOT EXISTS checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        project_id TEXT NOT NULL,
        commit_hash TEXT NOT NULL,
        prompt_preview TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id),
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      CREATE INDEX IF NOT EXISTS idx_checkpoints_session ON checkpoints(session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this.stmtInsertProject = this.db.query<ProjectRecord, [string, string, string, number, number]>(
      `INSERT INTO projects (id, name, path, created_at, last_opened_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       RETURNING id, name, path, created_at, last_opened_at`
    );

    this.stmtTouchProject = this.db.query<null, [number, string]>(
      `UPDATE projects SET last_opened_at = ?1 WHERE id = ?2`
    );

    this.stmtGetProjectById = this.db.query<ProjectRecord, [string]>(
      `SELECT id, name, path, created_at, last_opened_at FROM projects WHERE id = ?1`
    );

    this.stmtGetProjectByPath = this.db.query<ProjectRecord, [string]>(
      `SELECT id, name, path, created_at, last_opened_at FROM projects WHERE path = ?1`
    );

    this.stmtListProjects = this.db.query<ProjectRecord, []>(
      `SELECT id, name, path, created_at, last_opened_at
       FROM projects
       ORDER BY last_opened_at DESC, name ASC`
    );

    this.stmtDeleteCheckpointsBySession = this.db.query<null, [string]>(
      `DELETE FROM checkpoints WHERE session_id = ?1`
    );

    this.stmtDeleteEventsBySession = this.db.query<null, [string]>(
      `DELETE FROM events WHERE session_id = ?1`
    );

    this.stmtDeleteCheckpointsByProject = this.db.query<null, [string]>(
      `DELETE FROM checkpoints WHERE project_id = ?1`
    );

    this.stmtDeleteSessionsByProject = this.db.query<null, [string]>(
      `DELETE FROM sessions WHERE project_id = ?1`
    );

    this.stmtDeleteProject = this.db.query<null, [string]>(
      `DELETE FROM projects WHERE id = ?1`
    );

    this.stmtInsertSession = this.db.query<
      SessionRecord,
      [string, string, string | null, string | null, SessionStatus, number, number]
    >(
      `INSERT INTO sessions (id, project_id, acp_session_id, title, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       RETURNING id, project_id, acp_session_id, title, status, created_at, updated_at`
    );

    this.stmtGetSessionById = this.db.query<SessionRecord, [string]>(
      `SELECT id, project_id, acp_session_id, title, status, created_at, updated_at
       FROM sessions WHERE id = ?1`
    );

    this.stmtGetSessionByAcpId = this.db.query<SessionRecord, [string]>(
      `SELECT id, project_id, acp_session_id, title, status, created_at, updated_at
       FROM sessions WHERE acp_session_id = ?1 ORDER BY updated_at DESC LIMIT 1`
    );

    this.stmtListSessions = this.db.query<SessionRecord, []>(
      `SELECT id, project_id, acp_session_id, title, status, created_at, updated_at
       FROM sessions ORDER BY updated_at DESC`
    );

    this.stmtListSessionsByProject = this.db.query<SessionRecord, [string]>(
      `SELECT id, project_id, acp_session_id, title, status, created_at, updated_at
       FROM sessions WHERE project_id = ?1 ORDER BY updated_at DESC`
    );

    this.stmtUpdateSessionStatus = this.db.query<null, [SessionStatus, number, string]>(
      `UPDATE sessions SET status = ?1, updated_at = ?2 WHERE id = ?3`
    );

    this.stmtUpdateSessionAcpId = this.db.query<null, [string, number, string]>(
      `UPDATE sessions SET acp_session_id = ?1, updated_at = ?2 WHERE id = ?3`
    );

    this.stmtUpdateSessionTitle = this.db.query<null, [string, number, string]>(
      `UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3`
    );

    this.stmtCountSessions = this.db.query<{ count: number }, []>(
      `SELECT COUNT(*) AS count FROM sessions`
    );

    this.stmtInsertEvent = this.db.query<
      StoredEventRow,
      [string, string, string, number]
    >(
      `INSERT INTO events (session_id, type, payload_json, created_at)
       VALUES (?1, ?2, ?3, ?4)
       RETURNING event_id, session_id, type, payload_json, created_at`
    );

    this.stmtGetEventsAfter = this.db.query<StoredEventRow, [string, number]>(
      `SELECT event_id, session_id, type, payload_json, created_at
       FROM events
       WHERE session_id = ?1 AND event_id > ?2
       ORDER BY event_id ASC`
    );

    this.stmtGetEventsAfterLimit = this.db.query<StoredEventRow, [string, number, number]>(
      `SELECT event_id, session_id, type, payload_json, created_at
       FROM events
       WHERE session_id = ?1 AND event_id > ?2
       ORDER BY event_id ASC
       LIMIT ?3`
    );

    this.stmtGetLatestEventId = this.db.query<{ latest: number | null }, [string]>(
      `SELECT MAX(event_id) AS latest FROM events WHERE session_id = ?1`
    );

    this.stmtInsertCheckpoint = this.db.query<
      StoredCheckpointRow,
      [string, string, string, string, string, string, number]
    >(
      `INSERT INTO checkpoints (checkpoint_id, session_id, project, project_id, commit_hash, prompt_preview, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       RETURNING checkpoint_id, session_id, project, project_id, commit_hash, prompt_preview, created_at`
    );

    this.stmtListCheckpointsBySession = this.db.query<StoredCheckpointRow, [string]>(
      `SELECT checkpoint_id, session_id, project, project_id, commit_hash, prompt_preview, created_at
       FROM checkpoints
       WHERE session_id = ?1
       ORDER BY created_at DESC`
    );

    this.stmtGetCheckpoint = this.db.query<StoredCheckpointRow, [string, string]>(
      `SELECT checkpoint_id, session_id, project, project_id, commit_hash, prompt_preview, created_at
       FROM checkpoints
       WHERE session_id = ?1 AND checkpoint_id = ?2`
    );
  }

  upsertProject(name: string, absPath: string): ProjectRecord {
    const existing = this.stmtGetProjectByPath.get(absPath);
    if (existing) return existing;
    const now = Date.now();
    const id = crypto.randomUUID();
    const inserted = this.stmtInsertProject.get(id, name, absPath, now, now);
    if (!inserted) {
      throw new Error(`Failed to insert project ${name}`);
    }
    return inserted;
  }

  getProjectById(id: string): ProjectRecord | null {
    return this.stmtGetProjectById.get(id) ?? null;
  }

  getProjectByPath(absPath: string): ProjectRecord | null {
    return this.stmtGetProjectByPath.get(absPath) ?? null;
  }

  listProjects(): ProjectRecord[] {
    return this.stmtListProjects.all();
  }

  touchProject(id: string): void {
    this.stmtTouchProject.run(Date.now(), id);
  }

  deleteProject(projectId: string): { deletedSessions: string[] } {
    const tx = this.db.transaction((id: string) => {
      const sessionRows = this.stmtListSessionsByProject.all(id);
      const deletedSessions = sessionRows.map((s) => s.id);
      for (const sid of deletedSessions) {
        this.stmtDeleteCheckpointsBySession.run(sid);
        this.stmtDeleteEventsBySession.run(sid);
      }
      this.stmtDeleteCheckpointsByProject.run(id);
      this.stmtDeleteSessionsByProject.run(id);
      this.stmtDeleteProject.run(id);
      return { deletedSessions };
    });
    return tx(projectId);
  }

  createSession(projectId: string, acpSessionId: string | null = null): SessionRecord {
    const now = Date.now();
    const id = crypto.randomUUID();
    const inserted = this.stmtInsertSession.get(id, projectId, acpSessionId, null, "idle", now, now);
    if (!inserted) {
      throw new Error("Failed to insert session");
    }
    return inserted;
  }

  getSessionById(id: string): SessionRecord | null {
    return this.stmtGetSessionById.get(id) ?? null;
  }

  getSessionByAcpId(acpSessionId: string): SessionRecord | null {
    return this.stmtGetSessionByAcpId.get(acpSessionId) ?? null;
  }

  listSessions(projectId?: string): SessionRecord[] {
    return projectId
      ? this.stmtListSessionsByProject.all(projectId)
      : this.stmtListSessions.all();
  }

  updateSessionStatus(sessionId: string, status: SessionStatus): void {
    this.stmtUpdateSessionStatus.run(status, Date.now(), sessionId);
  }

  updateSessionAcpId(sessionId: string, acpSessionId: string): void {
    this.stmtUpdateSessionAcpId.run(acpSessionId, Date.now(), sessionId);
  }

  updateSessionTitle(sessionId: string, title: string): void {
    this.stmtUpdateSessionTitle.run(title, Date.now(), sessionId);
  }

  /**
   * Backfills titles for any session whose title is empty, "New Chat", or "Session <hex>"
   * using its first stored user_prompt event.
   */
  backfillGenericSessionTitles(): number {
    const sessions = this.stmtListSessions.all();
    let updated = 0;
    const firstPromptQuery = this.db.query<{ payload_json: string }, [string]>(
      `SELECT payload_json FROM events
       WHERE session_id = ?1 AND type = 'user_prompt'
       ORDER BY event_id ASC LIMIT 1`
    );
    for (const s of sessions) {
      if (!isGenericChatTitle(s.title)) continue;
      const row = firstPromptQuery.get(s.id);
      if (!row?.payload_json) continue;
      try {
        const parsed = JSON.parse(row.payload_json) as { text?: unknown };
        if (typeof parsed.text !== "string") continue;
        const derived = deriveChatTitle(parsed.text);
        if (!derived) continue;
        this.stmtUpdateSessionTitle.run(derived, s.updated_at, s.id);
        updated += 1;
      } catch {
        // Ignore malformed historical payload
      }
    }
    return updated;
  }

  countSessions(): number {
    return this.stmtCountSessions.get()?.count ?? 0;
  }

  /**
   * Synchronously persists an event and returns the assigned sequence-numbered event.
   * Synchronous execution guarantees strict arrival ordering under ACP notifications.
   */
  appendEvent<TPayload>(sessionId: string, type: StoredEventType, payload: TPayload): BridgeEvent<TPayload> {
    const createdAt = Date.now();
    const payloadJson = JSON.stringify(payload);
    const row = this.stmtInsertEvent.get(sessionId, type, payloadJson, createdAt);
    if (!row) {
      throw new Error(`Failed to persist event ${type} for session ${sessionId}`);
    }
    return {
      event_id: row.event_id,
      session_id: row.session_id,
      type: row.type,
      payload,
      created_at: row.created_at,
    };
  }

  getEventsAfter(sessionId: string, afterEventId: number): BridgeEvent[] {
    return this.stmtGetEventsAfter.all(sessionId, afterEventId).map(parseEventRow);
  }

  getEventsAfterPage(
    sessionId: string,
    afterEventId: number,
    limit: number
  ): { events: BridgeEvent[]; hasMore: boolean; latestEventId: number } {
    const rows = this.stmtGetEventsAfterLimit.all(sessionId, afterEventId, limit + 1);
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const latestEventId = this.getLatestEventId(sessionId);
    return {
      events: sliced.map(parseEventRow),
      hasMore,
      latestEventId,
    };
  }

  getLatestEventId(sessionId: string): number {
    return this.stmtGetLatestEventId.get(sessionId)?.latest ?? 0;
  }

  insertCheckpoint(input: CheckpointRecord): CheckpointRecord {
    const row = this.stmtInsertCheckpoint.get(
      input.checkpointId,
      input.sessionId,
      input.project,
      input.projectId,
      input.commitHash,
      input.promptPreview,
      input.createdAt
    );
    if (!row) {
      throw new Error(`Failed to persist checkpoint ${input.checkpointId}`);
    }
    return mapCheckpointRow(row);
  }

  listCheckpointsBySession(sessionId: string): CheckpointRecord[] {
    return this.stmtListCheckpointsBySession.all(sessionId).map(mapCheckpointRow);
  }

  getCheckpoint(sessionId: string, checkpointId: string): CheckpointRecord | null {
    const row = this.stmtGetCheckpoint.get(sessionId, checkpointId);
    return row ? mapCheckpointRow(row) : null;
  }

  getSetting(key: string): string | null {
    const row = this.db
      .query<{ value: string }, [string]>(`SELECT value FROM settings WHERE key = ?1`)
      .get(key);
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .query<null, [string, string, number]>(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, Date.now());
  }

  close(): void {
    this.db.close(false);
  }
}

function mapCheckpointRow(row: StoredCheckpointRow): CheckpointRecord {
  return {
    checkpointId: row.checkpoint_id,
    sessionId: row.session_id,
    project: row.project,
    projectId: row.project_id,
    commitHash: row.commit_hash,
    promptPreview: row.prompt_preview,
    createdAt: row.created_at,
  };
}

function parseEventRow(row: StoredEventRow): BridgeEvent {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = { raw: row.payload_json };
  }
  return {
    event_id: row.event_id,
    session_id: row.session_id,
    type: row.type,
    payload,
    created_at: row.created_at,
  };
}
