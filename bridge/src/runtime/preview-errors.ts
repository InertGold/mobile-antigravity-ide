import { redactSensitive } from "../config.ts";
import type { PreviewErrorRecord } from "../types.ts";

export const MAX_PREVIEW_ERRORS_PER_PROJECT = 25;
const MAX_TRACKED_PROJECTS = 64;

function clampText(raw: string | undefined, maxLen: number): string | undefined {
  if (!raw) return undefined;
  const cleaned = redactSensitive(raw).trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function normalizeTimestamp(raw: number | string | undefined): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return new Date(raw).toISOString();
  }
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

export class PreviewErrorBuffer {
  private readonly byProject = new Map<string, PreviewErrorRecord[]>();
  private nextId = 1;

  record(
    project: string,
    input: {
      kind: "error" | "unhandledrejection" | "fetch";
      message: string;
      stack?: string;
      url?: string;
      status?: number;
      timestamp?: number | string;
    }
  ): PreviewErrorRecord {
    let list = this.byProject.get(project);
    if (!list) {
      if (this.byProject.size >= MAX_TRACKED_PROJECTS) {
        const oldestKey = this.byProject.keys().next().value;
        if (oldestKey !== undefined) this.byProject.delete(oldestKey);
      }
      list = [];
      this.byProject.set(project, list);
    }

    const entry: PreviewErrorRecord = {
      id: this.nextId++,
      kind: input.kind,
      message: clampText(input.message, 600) ?? "Unknown browser error",
      ...(input.stack ? { stack: clampText(input.stack, 3000) } : {}),
      ...(input.url ? { url: clampText(input.url, 600) } : {}),
      ...(typeof input.status === "number" ? { status: input.status } : {}),
      timestamp: normalizeTimestamp(input.timestamp),
    };

    list.unshift(entry);
    if (list.length > MAX_PREVIEW_ERRORS_PER_PROJECT) {
      list.length = MAX_PREVIEW_ERRORS_PER_PROJECT;
    }
    return entry;
  }

  list(project: string): PreviewErrorRecord[] {
    return [...(this.byProject.get(project) ?? [])];
  }

  clear(project: string): number {
    const prev = this.byProject.get(project);
    const count = prev?.length ?? 0;
    this.byProject.delete(project);
    return count;
  }
}

export function renderPreviewCaptureScript(defaultProject?: string): string {
  const safeDefaultProject = defaultProject ? JSON.stringify(defaultProject) : "null";
  return `(function(){
  if (window.__AGY_ERR_CAPTURE__) return;
  window.__AGY_ERR_CAPTURE__ = true;
  var cur = document.currentScript;
  var srcUrl = null;
  try { srcUrl = cur && cur.src ? new URL(cur.src, location.href) : null; } catch (_) {}
  var origin = srcUrl ? srcUrl.origin : location.origin;
  var project = (srcUrl && srcUrl.searchParams.get("project")) || ${safeDefaultProject} || "";
  if (!project) return;
  var endpoint = origin + "/api/preview/errors?project=" + encodeURIComponent(project);
  var origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  function trim(v, n){ var s = v == null ? "" : String(v); return s.length > n ? s.slice(0, n) : s; }
  function send(payload){
    if (!origFetch) return;
    try {
      origFetch(endpoint, { method: "POST", mode: "cors", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch(function(){});
    } catch (_) {}
  }
  window.addEventListener("error", function(ev){
    send({ kind: "error", message: trim(ev.message || "Script error", 500), stack: trim(ev.error && ev.error.stack ? ev.error.stack : "", 2000), url: trim((ev.filename || location.href) + (ev.lineno ? ":" + ev.lineno + ":" + (ev.colno || 0) : ""), 500), timestamp: Date.now() });
  });
  window.addEventListener("unhandledrejection", function(ev){
    var r = ev.reason;
    send({ kind: "unhandledrejection", message: trim((r && r.message) || r || "Unhandled promise rejection", 500), stack: trim(r && r.stack ? r.stack : "", 2000), url: trim(location.href, 500), timestamp: Date.now() });
  });
  if (origFetch) {
    window.fetch = function(input, init){
      var reqUrl = typeof input === "string" ? input : (input && input.url) || "";
      if (reqUrl.indexOf("/api/preview/errors") !== -1) return origFetch(input, init);
      return origFetch(input, init).then(function(res){
        if (!res.ok) send({ kind: "fetch", message: trim("HTTP " + res.status + " " + (res.statusText || "") + " " + reqUrl, 500), url: trim(reqUrl, 500), status: res.status, timestamp: Date.now() });
        return res;
      }, function(err){
        send({ kind: "fetch", message: trim((err && err.message) || "Network request failed", 500), stack: trim(err && err.stack ? err.stack : "", 2000), url: trim(reqUrl, 500), status: 0, timestamp: Date.now() });
        throw err;
      });
    };
  }
})();\n`;
}
