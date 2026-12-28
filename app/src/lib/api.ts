import type {
  EventsPageResponse,
  FileEntry,
  FileReadResponse,
  FileWriteResponse,
  HealthResponse,
  ProjectRecord,
  SessionRecord,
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
