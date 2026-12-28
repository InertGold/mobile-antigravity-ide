import { Hono } from "hono";
import { serveStatic, upgradeWebSocket } from "@hono/bun";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { AcpSessionManager, BridgeSessionError } from "./acp/manager.ts";
import { AgyCliService } from "./cli/agy-cli.ts";
import { redactSensitive, type BridgeConfig } from "./config.ts";
import type { EventStore } from "./db/store.ts";
import { PathJailError, resolveInProjectJail, resolveProjectDir } from "./fs/jail.ts";
import {
  BRIDGE_VERSION,
  CreateProjectRequestSchema,
  CreateSessionRequestSchema,
  PutFileRequestSchema,
  WsClientMessageSchema,
  type EventsPageResponse,
  type FileEntry,
  type HealthResponse,
} from "./types.ts";
import type { WsHub } from "./ws/hub.ts";

const IGNORED_DIRS = new Set([".git", "node_modules"]);
const MAX_LIST_DEPTH = 5;
const DEFAULT_EVENTS_LIMIT = 500;
const MAX_EVENTS_LIMIT = 2000;

export interface BridgeAppDeps {
  config: BridgeConfig;
  store: EventStore;
  hub: WsHub;
  sessions: AcpSessionManager;
  cli: AgyCliService;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function renderPlaceholderHtml(config: BridgeConfig): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Antigravity Mobile IDE Bridge (Phase 0B)</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; margin: 2rem; line-height: 1.5; background: #0f172a; color: #e2e8f0; }
      code { background: #1e293b; padding: 0.15rem 0.35rem; border-radius: 4px; }
      a { color: #38bdf8; }
      ul { padding-left: 1.25rem; }
    </style>
  </head>
  <body>
    <h1>Antigravity Mobile IDE Bridge</h1>
    <p>Phase 0B (Gate 2) placeholder. React frontend UI will be served from <code>app/dist</code> in Phase 0C.</p>
    <ul>
      <li>Version: <code>${BRIDGE_VERSION}</code> (Bun <code>${Bun.version}</code>)</li>
      <li>Port: <code>${config.port}</code></li>
      <li>Health: <a href="/api/health">/api/health</a></li>
      <li>Usage: <a href="/api/usage">/api/usage</a></li>
      <li>Projects: <a href="/api/projects">/api/projects</a></li>
      <li>WebSocket: <code>/ws?sessionId=&lt;id&gt;&amp;last_event_id=&lt;N&gt;</code></li>
    </ul>
  </body>
</html>`;
}

async function listDirectoryEntries(
  projectRealRoot: string,
  startAbsDir: string,
  maxDepth: number,
  includeHidden: boolean
): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];

  async function walk(absDir: string, depth: number): Promise<void> {
    const dirItems = await readdir(absDir, { withFileTypes: true });
    dirItems.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const item of dirItems) {
      if (!includeHidden && item.name.startsWith(".")) continue;
      if (IGNORED_DIRS.has(item.name)) continue;

      const itemAbs = join(absDir, item.name);
      const relPath = relative(projectRealRoot, itemAbs).split(sep).join("/");

      if (item.isSymbolicLink()) {
        // Never follow symlinks when listing directory contents
        continue;
      }

      if (item.isDirectory()) {
        entries.push({ name: item.name, path: relPath, kind: "dir" });
        if (depth < maxDepth) {
          await walk(itemAbs, depth + 1);
        }
      } else if (item.isFile()) {
        const info = await stat(itemAbs);
        entries.push({
          name: item.name,
          path: relPath,
          kind: "file",
          size: info.size,
          modifiedAt: info.mtime.toISOString(),
        });
      }
    }
  }

  await walk(startAbsDir, 1);
  return entries;
}

async function syncProjectsFromDisk(config: BridgeConfig, store: EventStore) {
  await mkdir(config.projectsRoot, { recursive: true });
  const items = await readdir(config.projectsRoot, { withFileTypes: true });

  for (const item of items) {
    if (item.name.startsWith(".")) continue;
    if (!item.isDirectory()) continue;
    const candidate = join(config.projectsRoot, item.name);
    try {
      const realDir = await resolveProjectDir(config.projectsRoot, candidate);
      store.upsertProject(item.name, realDir);
    } catch {
      // Ignore any symlink or entry escaping projectsRoot
    }
  }

  return store.listProjects();
}

export function createBridgeApp(deps: BridgeAppDeps): Hono {
  const { config, store, hub, sessions, cli } = deps;
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof PathJailError) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof BridgeSessionError) {
      return c.json({ error: err.message, code: err.code }, err.status as 400 | 404 | 409 | 429 | 502);
    }
    const safeMessage = redactSensitive(err instanceof Error ? err.message : "Internal server error");
    return c.json({ error: safeMessage }, 500);
  });

  // Security headers for same-origin serving
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });

  // ---------- REST API ----------

  app.get("/api/health", async (c) => {
    const authenticated = await cli.isAuthenticated();
    const mem = process.memoryUsage();
    const acpStats = sessions.getStats();

    const body: HealthResponse = {
      ok: true,
      status: "ok",
      bridgeVersion: BRIDGE_VERSION,
      bunVersion: Bun.version,
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        rssBytes: mem.rss,
        rssMiB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      },
      authenticated,
      activeSessions: acpStats.activeSessions,
      runningTurns: acpStats.runningTurns,
      totalSessions: store.countSessions(),
      timestamp: new Date().toISOString(),
    };
    return c.json(body);
  });

  app.get("/api/usage", async (c) => {
    try {
      const usage = await cli.getUsage();
      return c.json(usage);
    } catch (err) {
      const msg = redactSensitive(err instanceof Error ? err.message : "Failed to fetch usage");
      return c.json({ error: msg }, 502);
    }
  });

  app.get("/api/projects", async (c) => {
    const projects = await syncProjectsFromDisk(config, store);
    return c.json({ projects });
  });

  app.post("/api/projects", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CreateProjectRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid project name.", details: parsed.error.issues }, 400);
    }

    await mkdir(config.projectsRoot, { recursive: true });
    const targetDir = join(config.projectsRoot, parsed.data.name);

    try {
      await mkdir(targetDir, { recursive: false });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") {
        return c.json({ error: `Project '${parsed.data.name}' already exists.` }, 409);
      }
      throw err;
    }

    const realDir = await resolveProjectDir(config.projectsRoot, targetDir);

    // Best-effort lightweight git init (no error if git repo already initialized)
    const gitInit = Bun.spawn(["git", "init", "-q"], {
      cwd: realDir,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    await gitInit.exited.catch(() => undefined);

    const project = store.upsertProject(parsed.data.name, realDir);
    return c.json({ project }, 201);
  });

  app.get("/api/files", async (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) {
      return c.json({ error: "Query parameter 'projectId' is required." }, 400);
    }
    const project = store.getProjectById(projectId);
    if (!project) {
      return c.json({ error: "Project not found." }, 404);
    }

    const relSubdir = c.req.query("path") ?? "";
    const depthRaw = c.req.query("depth");
    const depthParsed = parseNonNegativeInt(depthRaw, 2);
    if (depthParsed === null || depthParsed < 1 || depthParsed > MAX_LIST_DEPTH) {
      return c.json({ error: `Query parameter 'depth' must be an integer between 1 and ${MAX_LIST_DEPTH}.` }, 400);
    }
    const includeHidden = c.req.query("includeHidden") === "true";

    const projectRealRoot = await resolveProjectDir(config.projectsRoot, project.path);
    let resolved: { absPath: string; relPath: string; projectRealRoot: string };
    try {
      resolved = await resolveInProjectJail(projectRealRoot, relSubdir, {
        allowEmpty: true,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return c.json({ error: "Directory not found." }, 404);
      }
      throw err;
    }

    const dirStat = await stat(resolved.absPath);
    if (!dirStat.isDirectory()) {
      return c.json({ error: "Target path is not a directory." }, 400);
    }

    const entries = await listDirectoryEntries(
      resolved.projectRealRoot,
      resolved.absPath,
      depthParsed,
      includeHidden
    );
    return c.json({
      projectId: project.id,
      path: resolved.relPath,
      entries,
    });
  });

  app.get("/api/file", async (c) => {
    const projectId = c.req.query("projectId");
    const relPath = c.req.query("path");
    if (!projectId || !relPath) {
      return c.json({ error: "Query parameters 'projectId' and 'path' are required." }, 400);
    }
    const project = store.getProjectById(projectId);
    if (!project) {
      return c.json({ error: "Project not found." }, 404);
    }

    const projectRealRoot = await resolveProjectDir(config.projectsRoot, project.path);
    let resolved: { absPath: string; relPath: string };
    try {
      resolved = await resolveInProjectJail(projectRealRoot, relPath, {
        allowEmpty: false,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return c.json({ error: "File not found." }, 404);
      }
      throw err;
    }

    const info = await stat(resolved.absPath);
    if (!info.isFile()) {
      return c.json({ error: "Target path is not a regular file." }, 400);
    }
    if (info.size > config.maxFileBytes) {
      return c.json({ error: `File exceeds maximum allowed size (${config.maxFileBytes} bytes).` }, 413);
    }

    const content = await readFile(resolved.absPath, "utf8");
    return c.json({
      projectId: project.id,
      path: resolved.relPath,
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
    });
  });

  app.put("/api/file", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = PutFileRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid file write request.", details: parsed.error.issues }, 400);
    }

    const byteLength = Buffer.byteLength(parsed.data.content, "utf8");
    if (byteLength > config.maxFileBytes) {
      return c.json({ error: `Content exceeds maximum allowed size (${config.maxFileBytes} bytes).` }, 413);
    }

    const project = store.getProjectById(parsed.data.projectId);
    if (!project) {
      return c.json({ error: "Project not found." }, 404);
    }

    const projectRealRoot = await resolveProjectDir(config.projectsRoot, project.path);
    const resolved = await resolveInProjectJail(projectRealRoot, parsed.data.path, {
      allowEmpty: false,
      mustExist: false,
    });

    await mkdir(dirname(resolved.absPath), { recursive: true });
    // Re-verify parent directory remains inside project root after mkdir
    await resolveInProjectJail(projectRealRoot, parsed.data.path, {
      allowEmpty: false,
      mustExist: false,
    });

    const tempPath = join(dirname(resolved.absPath), `.bridge-tmp-${crypto.randomUUID()}`);
    try {
      await writeFile(tempPath, parsed.data.content, "utf8");
      await rename(tempPath, resolved.absPath);
    } catch (err) {
      await unlink(tempPath).catch(() => undefined);
      throw err;
    }

    const info = await stat(resolved.absPath);
    return c.json({
      projectId: project.id,
      path: resolved.relPath,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
    });
  });

  app.get("/api/sessions", (c) => {
    const projectId = c.req.query("projectId");
    const list = store.listSessions(projectId || undefined);
    return c.json({ sessions: list });
  });

  app.post("/api/sessions", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CreateSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid session request.", details: parsed.error.issues }, 400);
    }

    const session = await sessions.createOrResumeSession(parsed.data);
    return c.json({ session }, 201);
  });

  app.get("/api/sessions/:id/events", (c) => {
    const sessionId = c.req.param("id");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }

    const afterParsed = parseNonNegativeInt(c.req.query("after"), 0);
    if (afterParsed === null) {
      return c.json({ error: "Query parameter 'after' must be a non-negative integer." }, 400);
    }

    const limitParsed = parseNonNegativeInt(c.req.query("limit"), DEFAULT_EVENTS_LIMIT);
    if (limitParsed === null || limitParsed < 1 || limitParsed > MAX_EVENTS_LIMIT) {
      return c.json({ error: `Query parameter 'limit' must be between 1 and ${MAX_EVENTS_LIMIT}.` }, 400);
    }

    const page = store.getEventsAfterPage(sessionId, afterParsed, limitParsed);
    const body: EventsPageResponse = {
      sessionId,
      after: afterParsed,
      events: page.events,
      latestEventId: page.latestEventId,
      hasMore: page.hasMore,
    };
    return c.json(body);
  });

  // Never let unknown /api/* requests fall through to HTML placeholder or static files
  app.all("/api/*", (c) => c.json({ error: "API route not found." }, 404));

  // ---------- WebSocket (/ws?sessionId=<id>&last_event_id=<N>) ----------

  app.get("/ws", (c, next) => {
    const sessionId = c.req.query("sessionId");
    if (!sessionId) {
      return c.json({ error: "Query parameter 'sessionId' is required." }, 400);
    }
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }

    const rawLastEventId = c.req.query("last_event_id") ?? c.req.query("lastEventId");
    const lastEventId = parseNonNegativeInt(rawLastEventId, 0);
    if (lastEventId === null) {
      return c.json({ error: "Query parameter 'last_event_id' must be a non-negative integer." }, 400);
    }

    return upgradeWebSocket(c, {
      onOpen(_evt, ws) {
        // Strictly synchronous replay-then-subscribe (zero gaps, zero duplicates)
        hub.replayAndSubscribe(
          sessionId,
          ws,
          lastEventId,
          sessions.getSessionStatus(sessionId),
          sessions.getPendingPermissionIds(sessionId)
        );
      },
      onMessage(evt, ws) {
        const rawText =
          typeof evt.data === "string"
            ? evt.data
            : evt.data instanceof ArrayBuffer
              ? new TextDecoder().decode(evt.data)
              : null;

        if (!rawText) {
          hub.sendDirect(ws, {
            kind: "error",
            code: "UNSUPPORTED_FRAME",
            message: "Only UTF-8 JSON text frames are accepted.",
          });
          return;
        }

        let json: unknown;
        try {
          json = JSON.parse(rawText);
        } catch {
          hub.sendDirect(ws, {
            kind: "error",
            code: "INVALID_JSON",
            message: "Message body must be valid JSON.",
          });
          return;
        }

        const parsed = WsClientMessageSchema.safeParse(json);
        if (!parsed.success) {
          hub.sendDirect(ws, {
            kind: "error",
            code: "INVALID_MESSAGE",
            message: parsed.error.issues.map((i) => i.message).join("; "),
          });
          return;
        }

        const msg = parsed.data;
        if (msg.type === "ping") {
          hub.sendDirect(ws, { kind: "pong", ts: Date.now() });
          return;
        }

        if (msg.type === "permission_response") {
          const result = sessions.resolvePermission(sessionId, msg.requestId, msg.optionId);
          if (!result.ok) {
            hub.sendDirect(ws, {
              kind: "error",
              code: result.code,
              message: result.message,
            });
          }
          return;
        }

        if (msg.type === "cancel") {
          void sessions.cancelTurn(sessionId).catch((err) => {
            hub.sendDirect(ws, {
              kind: "error",
              code: "CANCEL_FAILED",
              message: redactSensitive(err instanceof Error ? err.message : String(err)),
            });
          });
          return;
        }

        if (msg.type === "prompt") {
          void sessions.sendPrompt(sessionId, msg.text).catch((err) => {
            const code = err instanceof BridgeSessionError ? err.code : "PROMPT_FAILED";
            const message = redactSensitive(err instanceof Error ? err.message : String(err));
            hub.sendDirect(ws, { kind: "error", code, message });
          });
        }
      },
      onClose(_evt, ws) {
        hub.unsubscribe(sessionId, ws);
      },
      onError(_evt, ws) {
        hub.unsubscribe(sessionId, ws);
      },
    });
  });

  // ---------- Static Assets / Placeholder Fallback ----------

  const indexHtmlPath = join(config.appDistDir, "index.html");
  const hasBuiltApp = existsSync(indexHtmlPath);

  if (hasBuiltApp) {
    const relativeDist = relative(process.cwd(), config.appDistDir) || ".";
    app.get("/*", serveStatic({ root: relativeDist }));
    app.get("/*", async (c) => {
      const html = await readFile(indexHtmlPath, "utf8");
      return c.html(html);
    });
  } else {
    app.get("/*", (c) => c.html(renderPlaceholderHtml(config)));
  }

  return app;
}
