import { del, get, keys, set } from "idb-keyval";
import type { FileEntry, FileReadResponse } from "../types.ts";

const LAST_EVENT_PREFIX = "agy:last_event_id:";
const FILE_CACHE_PREFIX = "agy:file:";
const TREE_CACHE_PREFIX = "agy:tree:";
const ACTIVE_PROJECT_KEY = "agy:active_project_id";
const ACTIVE_SESSION_PREFIX = "agy:active_session_id:";

export async function getLastEventId(sessionId: string): Promise<number> {
  try {
    const val = await get<number>(`${LAST_EVENT_PREFIX}${sessionId}`);
    return typeof val === "number" && Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
  } catch {
    return 0;
  }
}

export async function setLastEventId(sessionId: string, eventId: number): Promise<void> {
  if (!Number.isFinite(eventId) || eventId < 0) return;
  try {
    await set(`${LAST_EVENT_PREFIX}${sessionId}`, Math.floor(eventId));
  } catch {
    // Ignore storage quota errors
  }
}

export async function getCachedFile(
  projectId: string,
  path: string
): Promise<FileReadResponse | null> {
  try {
    const val = await get<FileReadResponse>(`${FILE_CACHE_PREFIX}${projectId}:${path}`);
    return val ?? null;
  } catch {
    return null;
  }
}

export async function setCachedFile(file: FileReadResponse): Promise<void> {
  try {
    await set(`${FILE_CACHE_PREFIX}${file.projectId}:${file.path}`, file);
  } catch {
    // Ignore storage quota errors
  }
}

export async function removeCachedFile(projectId: string, path: string): Promise<void> {
  try {
    await del(`${FILE_CACHE_PREFIX}${projectId}:${path}`);
  } catch {
    // ignore
  }
}

export async function removeCachedFilesByPrefix(projectId: string, prefixPath: string): Promise<void> {
  try {
    const exactKey = `${FILE_CACHE_PREFIX}${projectId}:${prefixPath}`;
    const dirPrefix = `${FILE_CACHE_PREFIX}${projectId}:${prefixPath}/`;
    const allKeys = await keys();
    for (const k of allKeys) {
      if (typeof k === "string" && (k === exactKey || k.startsWith(dirPrefix))) {
        await del(k);
      }
    }
  } catch {
    // ignore
  }
}

export async function getCachedTree(projectId: string): Promise<FileEntry[] | null> {
  try {
    const val = await get<FileEntry[]>(`${TREE_CACHE_PREFIX}${projectId}`);
    return Array.isArray(val) ? val : null;
  } catch {
    return null;
  }
}

export async function setCachedTree(projectId: string, entries: FileEntry[]): Promise<void> {
  try {
    await set(`${TREE_CACHE_PREFIX}${projectId}`, entries);
  } catch {
    // Ignore storage quota errors
  }
}

export async function getStoredActiveProjectId(): Promise<string | null> {
  try {
    return (await get<string>(ACTIVE_PROJECT_KEY)) ?? null;
  } catch {
    return null;
  }
}

export async function setStoredActiveProjectId(projectId: string): Promise<void> {
  try {
    await set(ACTIVE_PROJECT_KEY, projectId);
  } catch {
    // ignore
  }
}

export async function getStoredActiveSessionId(projectId: string): Promise<string | null> {
  try {
    return (await get<string>(`${ACTIVE_SESSION_PREFIX}${projectId}`)) ?? null;
  } catch {
    return null;
  }
}

export async function setStoredActiveSessionId(
  projectId: string,
  sessionId: string
): Promise<void> {
  try {
    await set(`${ACTIVE_SESSION_PREFIX}${projectId}`, sessionId);
  } catch {
    // ignore
  }
}

export async function removeCachedProject(projectId: string): Promise<void> {
  try {
    await del(`${TREE_CACHE_PREFIX}${projectId}`);
    await del(`${ACTIVE_SESSION_PREFIX}${projectId}`);
    const filePrefix = `${FILE_CACHE_PREFIX}${projectId}:`;
    const allKeys = await keys();
    for (const k of allKeys) {
      if (typeof k === "string" && k.startsWith(filePrefix)) {
        await del(k);
      }
    }
  } catch {
    // ignore
  }
}
