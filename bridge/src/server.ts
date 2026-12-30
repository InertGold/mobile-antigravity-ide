import { Hono } from "hono";
import { serveStatic, upgradeWebSocket } from "@hono/bun";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { AcpSessionManager, BridgeSessionError } from "./acp/manager.ts";
import { AgyCliService } from "./cli/agy-cli.ts";
import { AgyAuthFlowManager, AuthFlowError } from "./cli/auth-flow.ts";
import { redactSensitive, type BridgeConfig } from "./config.ts";
import { ConfigManager, ConfigManagerError } from "./config/manager.ts";
import type { EventStore } from "./db/store.ts";
import {
  assertNotProtectedPath,
  PathJailError,
  resolveInProjectJail,
  resolveNoFollowInProjectJail,
  resolveProjectDir,
} from "./fs/jail.ts";
import { CheckpointNotFoundError, ShadowCheckpointManager } from "./git/checkpoints.ts";
import { GitServiceError, JailedGitService } from "./git/service.ts";
import { PreviewErrorBuffer, renderPreviewCaptureScript } from "./runtime/preview-errors.ts";
import {
  detectListeningDevPorts,
  extractPreviewPortFromReferer,
  isIdeOwnedPath,
  matchPreviewPath,
  parsePreviewPort,
  proxyHttpToPort,
} from "./runtime/preview-proxy.ts";
import { ProcessManager, ProcessManagerError } from "./runtime/process-manager.ts";
import {
  AuthLoginCancelRequestSchema,
  AuthLoginSubmitRequestSchema,
  BRIDGE_VERSION,
  CreateFileRequestSchema,
  CreateProjectRequestSchema,
  CreateSessionRequestSchema,
  DeleteFileRequestSchema,
  DeleteRuleRequestSchema,
  DeleteSkillRequestSchema,
  GitBranchRequestSchema,
  GitCommitRequestSchema,
  GitProjectRefSchema,
  GitStageRequestSchema,
  PreviewErrorInputSchema,
  ProjectNameSchema,
  PutEnvRequestSchema,
  PutFileRequestSchema,
  PutRuleRequestSchema,
  PutSkillRequestSchema,
  RenameFileRequestSchema,
  SetExecutionModeRequestSchema,
  SetSessionModelRequestSchema,
  StartProcessRequestSchema,
  WsClientMessageSchema,
  type ArtifactRecord,
  type EventsPageResponse,
  type FileEntry,
  type HealthResponse,
  type SessionStateResponse,
} from "./types.ts";
import type { WsHub } from "./ws/hub.ts";

const IGNORED_DIRS = new Set([".git", "node_modules"]);
const MAX_LIST_DEPTH = 5;
const DEFAULT_EVENTS_LIMIT = 500;
const MAX_EVENTS_LIMIT = 2000;
const MAX_ARTIFACTS = 100;
const MAX_ARTIFACT_BYTES = 512 * 1024;
const MAX_PREVIEW_ERROR_BODY_BYTES = 16 * 1024;
const ARTIFACT_MD_EXTS = new Set([".md", ".markdown"]);
const ARTIFACT_MMD_EXTS = new Set([".mmd", ".mermaid"]);

export interface BridgeAppDeps {
  config: BridgeConfig;
  store: EventStore;
  hub: WsHub;
  sessions: AcpSessionManager;
  cli: AgyCliService;
  authFlow: AgyAuthFlowManager;
  checkpoints: ShadowCheckpointManager;
  git: JailedGitService;
  processes: ProcessManager;
  configManager: ConfigManager;
  previewErrors?: PreviewErrorBuffer;
  getBridgePort?: () => number;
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

  // Auto-prune stale SQLite rows whose on-disk directories were manually removed or escaped projectsRoot
  for (const row of store.listProjects()) {
    try {
      const realDir = await resolveProjectDir(config.projectsRoot, row.path);
      const info = await stat(realDir);
      if (!info.isDirectory()) {
        store.deleteProject(row.id);
      }
    } catch {
      store.deleteProject(row.id);
    }
  }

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

function artifactKindFromExt(filePath: string): "markdown" | "mermaid" | null {
  const ext = extname(filePath).toLowerCase();
  if (ARTIFACT_MD_EXTS.has(ext)) return "markdown";
  if (ARTIFACT_MMD_EXTS.has(ext)) return "mermaid";
  return null;
}

async function listArtifactsForProject(projectRealRoot: string): Promise<ArtifactRecord[]> {
  const results: ArtifactRecord[] = [];
  const seen = new Set<string>();

  const pushFile = async (
    absPath: string,
    source: ArtifactRecord["source"]
  ): Promise<void> => {
    if (results.length >= MAX_ARTIFACTS) return;
    const relPath = relative(projectRealRoot, absPath).split(sep).join("/");
    if (seen.has(relPath)) return;
    const kind = artifactKindFromExt(relPath);
    if (!kind) return;
    const info = await lstat(absPath).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile() || info.size > MAX_ARTIFACT_BYTES) return;
    seen.add(relPath);
    results.push({
      path: relPath,
      name: relPath.split("/").pop() ?? relPath,
      source,
      kind,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
    });
  };

  const walkDir = async (
    absDir: string,
    source: ArtifactRecord["source"],
    maxDepth: number,
    depth = 1
  ): Promise<void> => {
    if (results.length >= MAX_ARTIFACTS) return;
    const dirInfo = await lstat(absDir).catch(() => null);
    if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return;
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= MAX_ARTIFACTS) break;
      if (entry.isSymbolicLink()) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const itemAbs = join(absDir, entry.name);
      if (entry.isDirectory() && depth < maxDepth) {
        await walkDir(itemAbs, source, maxDepth, depth + 1);
      } else if (entry.isFile()) {
        await pushFile(itemAbs, source);
      }
    }
  };

  await walkDir(join(projectRealRoot, ".agent", "artifacts"), "artifact", 3);
  await walkDir(join(projectRealRoot, "docs"), "docs", 2);

  // Root *.md / *.mmd / *.mermaid
  const rootEntries = await readdir(projectRealRoot, { withFileTypes: true }).catch(() => []);
  rootEntries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of rootEntries) {
    if (results.length >= MAX_ARTIFACTS) break;
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    await pushFile(join(projectRealRoot, entry.name), "root");
  }

  return results;
}

function setPreviewCorsHeaders(headerFn: (name: string, value: string) => void): void {
  headerFn("Access-Control-Allow-Origin", "*");
  headerFn("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headerFn("Access-Control-Allow-Headers", "Content-Type");
}

export function createBridgeApp(deps: BridgeAppDeps): Hono {
  const { config, store, hub, sessions, cli, authFlow, checkpoints, git, processes, configManager } = deps;
  const previewErrors = deps.previewErrors ?? new PreviewErrorBuffer();
  const getBridgePort = deps.getBridgePort ?? (() => config.port);
  store.backfillGenericSessionTitles();
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof PathJailError) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof AuthFlowError) {
      return c.json(
        { status: "error", error: err.message, code: err.code },
        err.status as 400 | 404 | 409 | 502 | 504
      );
    }
    if (err instanceof ProcessManagerError) {
      return c.json(
        { error: err.message, code: err.code },
        err.status as 400 | 403 | 404 | 409 | 429 | 500
      );
    }
    if (err instanceof ConfigManagerError) {
      return c.json(
        { error: err.message, code: err.code },
        err.status as 400 | 403 | 404 | 409 | 413 | 500
      );
    }
    if (err instanceof CheckpointNotFoundError) {
      return c.json({ error: err.message, code: "CHECKPOINT_NOT_FOUND" }, 404);
    }
    if (err instanceof GitServiceError) {
      return c.json({ ok: false, error: err.message, code: err.code }, err.status as 400 | 401 | 404 | 409 | 500 | 502 | 504);
    }
    if (err instanceof BridgeSessionError) {
      return c.json({ error: err.message, code: err.code }, err.status as 400 | 404 | 409 | 429 | 500 | 502);
    }
    const safeMessage = redactSensitive(err instanceof Error ? err.message : "Internal server error");
    return c.json({ error: safeMessage }, 500);
  });

  async function resolveStoredProject(projectId: string) {
    const project = store.getProjectById(projectId);
    if (!project) {
      throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
    }
    try {
      const realPath = await resolveProjectDir(config.projectsRoot, project.path);
      const info = await stat(realPath);
      if (!info.isDirectory()) {
        store.deleteProject(project.id);
        throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
      }
      return { project, realPath };
    } catch (err) {
      if (err instanceof BridgeSessionError) throw err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR" || err instanceof PathJailError) {
        store.deleteProject(project.id);
        throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
      }
      throw err;
    }
  }

  async function resolveProjectByRef(ref: { project?: string; projectId?: string }) {
    if (ref.projectId) {
      return resolveStoredProject(ref.projectId);
    }

    const nameParsed = ProjectNameSchema.safeParse(ref.project);
    if (!nameParsed.success) {
      throw new PathJailError("Invalid project name.", 400);
    }

    await syncProjectsFromDisk(config, store);
    const candidate = join(config.projectsRoot, nameParsed.data);
    let realPath: string;
    try {
      realPath = await resolveProjectDir(config.projectsRoot, candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
      }
      throw err;
    }

    const project = store.upsertProject(nameParsed.data, realPath);
    return { project, realPath };
  }

  async function resolveDirectProjectDirForName(rawName: string): Promise<{ name: string; realProjectsRoot: string; realDir: string }> {
    let decoded = rawName;
    try {
      decoded = decodeURIComponent(rawName);
    } catch {
      throw new PathJailError("Malformed project name encoding.", 400);
    }
    if (decoded.includes("/") || decoded.includes("\\") || decoded.includes("..") || decoded.includes("\0")) {
      throw new PathJailError("Invalid project name.", 400);
    }
    const parsed = ProjectNameSchema.safeParse(decoded);
    if (!parsed.success) {
      throw new PathJailError("Invalid project name.", 400);
    }
    const realProjectsRoot = await realpath(config.projectsRoot);
    const candidate = join(realProjectsRoot, parsed.data);
    let info;
    try {
      info = await lstat(candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
      }
      throw err;
    }
    if (info.isSymbolicLink()) {
      throw new PathJailError("Symlinked project directories are forbidden.", 403);
    }
    if (!info.isDirectory()) {
      throw new BridgeSessionError("PROJECT_NOT_FOUND", "Project not found.", 404);
    }
    const realDir = await resolveProjectDir(realProjectsRoot, candidate);
    if (dirname(realDir) !== realProjectsRoot) {
      throw new PathJailError("Project path escapes projects root.", 403);
    }
    return { name: parsed.data, realProjectsRoot, realDir };
  }

  // Security headers for same-origin serving (preview proxy uses same-origin Referrer-Policy
  // so root-relative sub-requests carry Referer for dev-server asset/HMR routing).
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    if (!c.res.headers.has("Referrer-Policy") && !c.req.path.startsWith("/preview")) {
      c.header("Referrer-Policy", "no-referrer");
    }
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

  app.post("/api/keepalive", (c) => c.body(null, 204));

  app.get("/api/usage", async (c) => {
    try {
      const usage = await cli.getUsage();
      return c.json(usage);
    } catch (err) {
      const msg = redactSensitive(err instanceof Error ? err.message : "Failed to fetch usage");
      return c.json({ error: msg }, 502);
    }
  });

  // ---------- In-App Headless `agy login --no-browser` API ----------

  app.get("/api/auth/status", async (c) => {
    const status = await authFlow.getStatus();
    return c.json(status);
  });

  app.post("/api/auth/login/start", async (c) => {
    const started = await authFlow.startLogin();
    return c.json(started);
  });

  app.post("/api/auth/login/submit", async (c) => {
    // NEVER log rawBody, authorization code, or callback URL
    const rawBody = await c.req.json().catch(() => null);
    const parsed = AuthLoginSubmitRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { status: "error", error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const result = await authFlow.submitCode(parsed.data.loginId, parsed.data.code);
    return c.json(result);
  });

  app.post("/api/auth/login/cancel", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = AuthLoginCancelRequestSchema.safeParse(rawBody ?? {});
    const loginId = parsed.success ? parsed.data.loginId : undefined;
    const result = await authFlow.cancelLogin(loginId);
    return c.json(result);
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

    // Best-effort lightweight git init defaulting to 'main' branch
    let gitInit = Bun.spawn(["git", "init", "-q", "-b", "main"], {
      cwd: realDir,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const initExit = await gitInit.exited.catch(() => 1);
    if (initExit !== 0) {
      gitInit = Bun.spawn(["git", "init", "-q"], {
        cwd: realDir,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      await gitInit.exited.catch(() => undefined);
    }

    const project = store.upsertProject(parsed.data.name, realDir);
    return c.json({ project }, 201);
  });

  app.get("/api/projects/:name/archive", async (c) => {
    const { name, realProjectsRoot } = await resolveDirectProjectDirForName(c.req.param("name"));
    const tarProc = Bun.spawn(
      [
        "tar",
        "-cz",
        "-C",
        realProjectsRoot,
        "--exclude=node_modules",
        "--exclude=*/node_modules",
        "--exclude=.next",
        "--exclude=*/.next",
        "--exclude=dist",
        "--exclude=*/dist",
        "--exclude=.venv",
        "--exclude=*/.venv",
        "--exclude=.env*",
        "--exclude=*/.env*",
        name,
      ],
      {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }
    );

    if (!tarProc.stdout || typeof tarProc.stdout === "number") {
      try {
        tarProc.kill();
      } catch {
        // ignore
      }
      return c.json({ error: "Failed to initialize archive stream." }, 500);
    }

    const safeFileName = `${name}.tar.gz`.replace(/[^a-zA-Z0-9._-]/g, "_");
    c.req.raw.signal.addEventListener(
      "abort",
      () => {
        try {
          tarProc.kill();
        } catch {
          // ignore
        }
      },
      { once: true }
    );

    return new Response(tarProc.stdout, {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${safeFileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  app.delete("/api/projects/:name", async (c) => {
    const { name, realProjectsRoot, realDir } = await resolveDirectProjectDirForName(c.req.param("name"));
    if (realDir === realProjectsRoot || dirname(realDir) !== realProjectsRoot) {
      throw new PathJailError("Refusing to delete path outside projects root.", 403);
    }

    const stoppedProcesses = await processes.stopProject(name);
    const matchingProject =
      store.getProjectByPath(realDir) ??
      store.listProjects().find((p) => p.name === name) ??
      null;

    if (matchingProject) {
      const existingSessions = store.listSessions(matchingProject.id);
      for (const sess of existingSessions) {
        hub.closeSession(sess.id, 1001, "Project deleted");
      }
      await sessions.shutdownProject(matchingProject.id);
      store.deleteProject(matchingProject.id);
    }

    await rm(realDir, { recursive: true, force: false });
    await checkpoints.deleteProjectRepo(name).catch(() => undefined);
    previewErrors.clear(name);

    return c.json({
      ok: true,
      deleted: name,
      stoppedProcesses,
    });
  });

  app.get("/api/files", async (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) {
      return c.json({ error: "Query parameter 'projectId' is required." }, 400);
    }
    const { project, realPath: projectRealRoot } = await resolveStoredProject(projectId);

    const relSubdir = c.req.query("path") ?? "";
    const depthRaw = c.req.query("depth");
    const depthParsed = parseNonNegativeInt(depthRaw, 2);
    if (depthParsed === null || depthParsed < 1 || depthParsed > MAX_LIST_DEPTH) {
      return c.json({ error: `Query parameter 'depth' must be an integer between 1 and ${MAX_LIST_DEPTH}.` }, 400);
    }
    const includeHidden = c.req.query("includeHidden") === "true";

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
    const { project, realPath: projectRealRoot } = await resolveStoredProject(projectId);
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

    const { project, realPath: projectRealRoot } = await resolveStoredProject(parsed.data.projectId);
    const resolved = await resolveInProjectJail(projectRealRoot, parsed.data.path, {
      allowEmpty: false,
      mustExist: false,
    });
    assertNotProtectedPath(resolved.relPath, "write");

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

  app.post("/api/file/create", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CreateFileRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid file create request.", details: parsed.error.issues }, 400);
    }

    const content = parsed.data.content ?? "";
    if (parsed.data.kind === "file" && Buffer.byteLength(content, "utf8") > config.maxFileBytes) {
      return c.json({ error: `Content exceeds maximum allowed size (${config.maxFileBytes} bytes).` }, 413);
    }

    const { project, realPath: projectRealRoot } = await resolveStoredProject(parsed.data.projectId);
    const resolved = await resolveNoFollowInProjectJail(projectRealRoot, parsed.data.path, {
      allowEmpty: false,
      mustExist: false,
    });
    assertNotProtectedPath(resolved.relPath, "create");

    // Reject if target already exists
    let alreadyExists = false;
    try {
      await lstat(resolved.absPath);
      alreadyExists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    if (alreadyExists) {
      return c.json({ error: `Path '${resolved.relPath}' already exists.` }, 409);
    }

    if (parsed.data.kind === "dir") {
      await mkdir(resolved.absPath, { recursive: true });
      await resolveNoFollowInProjectJail(projectRealRoot, parsed.data.path, {
        allowEmpty: false,
        mustExist: true,
      });
      const info = await lstat(resolved.absPath);
      return c.json(
        {
          projectId: project.id,
          path: resolved.relPath,
          kind: "dir",
          size: 0,
          modifiedAt: info.mtime.toISOString(),
        },
        201
      );
    }

    await mkdir(dirname(resolved.absPath), { recursive: true });
    await resolveNoFollowInProjectJail(projectRealRoot, parsed.data.path, {
      allowEmpty: false,
      mustExist: false,
    });

    const tempPath = join(dirname(resolved.absPath), `.bridge-tmp-${crypto.randomUUID()}`);
    try {
      await writeFile(tempPath, content, "utf8");
      await rename(tempPath, resolved.absPath);
    } catch (err) {
      await unlink(tempPath).catch(() => undefined);
      throw err;
    }

    const info = await stat(resolved.absPath);
    return c.json(
      {
        projectId: project.id,
        path: resolved.relPath,
        kind: "file",
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      },
      201
    );
  });

  app.post("/api/file/rename", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = RenameFileRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid file rename request.", details: parsed.error.issues }, 400);
    }

    const { project, realPath: projectRealRoot } = await resolveStoredProject(parsed.data.projectId);
    let fromResolved: { absPath: string; relPath: string };
    try {
      fromResolved = await resolveNoFollowInProjectJail(projectRealRoot, parsed.data.from, {
        allowEmpty: false,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return c.json({ error: "Source path not found." }, 404);
      }
      throw err;
    }
    assertNotProtectedPath(fromResolved.relPath, "rename");

    const toResolved = await resolveNoFollowInProjectJail(projectRealRoot, parsed.data.to, {
      allowEmpty: false,
      mustExist: false,
    });
    assertNotProtectedPath(toResolved.relPath, "rename into");

    if (fromResolved.relPath === toResolved.relPath) {
      return c.json({ projectId: project.id, from: fromResolved.relPath, to: toResolved.relPath });
    }
    if (toResolved.relPath.startsWith(`${fromResolved.relPath}/`)) {
      return c.json({ error: "Cannot move a directory into itself." }, 400);
    }

    let destExists = false;
    try {
      await lstat(toResolved.absPath);
      destExists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    if (destExists) {
      return c.json({ error: `Destination '${toResolved.relPath}' already exists.` }, 409);
    }

    await mkdir(dirname(toResolved.absPath), { recursive: true });
    await resolveNoFollowInProjectJail(projectRealRoot, parsed.data.to, {
      allowEmpty: false,
      mustExist: false,
    });

    await rename(fromResolved.absPath, toResolved.absPath);
    return c.json({
      projectId: project.id,
      from: fromResolved.relPath,
      to: toResolved.relPath,
    });
  });

  app.delete("/api/file", async (c) => {
    let projectId = c.req.query("projectId");
    let relPath = c.req.query("path");
    if (!projectId || !relPath) {
      const rawBody = await c.req.json().catch(() => null);
      const parsed = DeleteFileRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: "Parameters 'projectId' and 'path' are required." }, 400);
      }
      projectId = parsed.data.projectId;
      relPath = parsed.data.path;
    }

    const { project, realPath: projectRealRoot } = await resolveStoredProject(projectId);

    // Explicitly check raw path for root or .git before filesystem lookups
    const rawTrimmed = relPath.trim();
    if (rawTrimmed === "" || rawTrimmed === "." || rawTrimmed === "/") {
      return c.json({ error: "Cannot delete project root." }, 403);
    }

    let resolved: { absPath: string; relPath: string };
    try {
      resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
        allowEmpty: false,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return c.json({ error: "Path not found." }, 404);
      }
      throw err;
    }
    assertNotProtectedPath(resolved.relPath, "delete");

    await rm(resolved.absPath, { recursive: true, force: false });
    return c.json({
      projectId: project.id,
      path: resolved.relPath,
      deleted: true,
    });
  });

  // ---------- Jailed Git Control API ----------

  app.get("/api/git/status", async (c) => {
    const project = c.req.query("project") || undefined;
    const projectId = c.req.query("projectId") || undefined;
    const parsed = GitProjectRefSchema.safeParse({ project, projectId });
    if (!parsed.success) {
      return c.json({ error: "Query parameter 'project' or 'projectId' is required." }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const status = await git.getStatus(proj.name, proj.id, realPath);
    return c.json(status);
  });

  app.post("/api/git/init", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = GitProjectRefSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid git init request.", details: parsed.error.issues }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const result = await git.initRepo(proj.name, proj.id, realPath);
    return c.json(result);
  });

  app.get("/api/git/diff", async (c) => {
    const project = c.req.query("project") || undefined;
    const projectId = c.req.query("projectId") || undefined;
    const parsed = GitProjectRefSchema.safeParse({ project, projectId });
    if (!parsed.success) {
      return c.json({ error: "Query parameter 'project' or 'projectId' is required." }, 400);
    }
    const diffPath = c.req.query("path") || undefined;
    const stagedRaw = c.req.query("staged");
    const stagedFlag = stagedRaw === "true" ? true : stagedRaw === "false" ? false : undefined;
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const diff = await git.getDiff(proj.name, proj.id, realPath, diffPath, stagedFlag);
    return c.json(diff);
  });

  app.post("/api/git/stage", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = GitStageRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid git stage request.", details: parsed.error.issues }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const status = await git.stage(proj.name, proj.id, realPath, {
      paths: parsed.data.paths,
      all: parsed.data.all,
      action: parsed.data.action,
    });
    return c.json({ ok: true, status });
  });

  app.post("/api/git/commit", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = GitCommitRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid git commit request.", details: parsed.error.issues }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const result = await git.commit(proj.name, proj.id, realPath, parsed.data.message);
    return c.json(result);
  });

  app.post("/api/git/branch", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = GitBranchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid git branch request.", details: parsed.error.issues }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const result = await git.switchOrCreateBranch(
      proj.name,
      proj.id,
      realPath,
      parsed.data.name,
      parsed.data.create
    );
    return c.json(result);
  });

  app.post("/api/git/push", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = GitProjectRefSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid git push request.", details: parsed.error.issues }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const result = await git.push(proj.name, proj.id, realPath);
    return c.json(result);
  });

  app.post("/api/git/pull", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = GitProjectRefSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid git pull request.", details: parsed.error.issues }, 400);
    }
    const { project: proj, realPath } = await resolveProjectByRef(parsed.data);
    const result = await git.pull(proj.name, proj.id, realPath);
    return c.json(result);
  });

  app.get("/api/sessions", (c) => {
    store.backfillGenericSessionTitles();
    const projectId = c.req.query("projectId");
    const list = store.listSessions(projectId || undefined).map((s) => ({
      ...s,
      status: sessions.getSessionStatus(s.id),
    }));
    return c.json({ sessions: list });
  });

  app.get("/api/sessions/:id", (c) => {
    store.backfillGenericSessionTitles();
    const sessionId = c.req.param("id");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }
    const status = sessions.getSessionStatus(sessionId);
    const pendingPermissions = sessions.getPendingPermissions(sessionId);
    const model = sessions.getSessionModel(sessionId);
    const executionMode = sessions.getExecutionMode();
    const body: SessionStateResponse = {
      session: { ...session, status },
      status,
      latestEventId: store.getLatestEventId(sessionId),
      pendingPermissions,
      model,
      executionMode,
    };
    return c.json(body);
  });

  app.get("/api/models", async (c) => {
    const sessionId = c.req.query("sessionId") || undefined;
    const acpModels = sessions.getAvailableModels(sessionId);
    const cliModels = await cli.listModels();
    const models = acpModels.length > 0 ? acpModels : cliModels;
    const modelGroups = sessions.getModelGroups(sessionId, models);
    const activeModel = sessions.getSessionModel(sessionId ?? "");
    const executionMode = sessions.getExecutionMode();
    return c.json({ activeModel, models, modelGroups, executionMode });
  });

  app.get("/api/preferences", (c) => {
    return c.json({
      executionMode: sessions.getExecutionMode(),
      activeModel: sessions.getSessionModel(""),
    });
  });

  app.put("/api/preferences/model", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = SetSessionModelRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const fallbackModels =
      sessions.getAvailableModels().length > 0 ? [] : await cli.listModels();
    const result = await sessions.setPreferredModel(parsed.data, fallbackModels);
    return c.json({
      ok: true,
      model: result.activeModel,
      modelGroups: result.modelGroups,
    });
  });

  app.put("/api/preferences/mode", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = SetExecutionModeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const executionMode = await sessions.setExecutionMode(parsed.data.mode);
    return c.json({ ok: true, executionMode });
  });

  app.put("/api/sessions/:id/mode", async (c) => {
    const sessionId = c.req.param("id");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }
    const rawBody = await c.req.json().catch(() => null);
    const parsed = SetExecutionModeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const executionMode = await sessions.setExecutionMode(parsed.data.mode, sessionId);
    return c.json({ ok: true, executionMode });
  });

  app.put("/api/sessions/:id/model", async (c) => {
    const sessionId = c.req.param("id");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }
    const rawBody = await c.req.json().catch(() => null);
    const parsed = SetSessionModelRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const fallbackModels =
      sessions.getAvailableModels(sessionId).length > 0
        ? []
        : await cli.listModels();
    const result = await sessions.setSessionModel(
      sessionId,
      parsed.data,
      fallbackModels
    );
    return c.json({
      ok: true,
      model: result.activeModel,
      modelGroups: result.modelGroups,
    });
  });

  app.post("/api/sessions", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = CreateSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid session request.", details: parsed.error.issues }, 400);
    }

    await resolveStoredProject(parsed.data.projectId);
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

  // ---------- Shadow-Git Checkpoints & Turn Rewind API ----------

  app.get("/api/sessions/:id/checkpoints", (c) => {
    const sessionId = c.req.param("id");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }
    return c.json({
      sessionId,
      checkpoints: checkpoints.listCheckpoints(sessionId),
    });
  });

  app.get("/api/sessions/:id/checkpoints/:checkpointId/preview", async (c) => {
    const sessionId = c.req.param("id");
    const checkpointId = c.req.param("checkpointId");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }
    const preview = await checkpoints.previewRewind(sessionId, checkpointId);
    return c.json(preview);
  });

  app.post("/api/sessions/:id/rewind/:checkpointId", async (c) => {
    const sessionId = c.req.param("id");
    const checkpointId = c.req.param("checkpointId");
    const session = store.getSessionById(sessionId);
    if (!session) {
      return c.json({ error: "Session not found." }, 404);
    }
    if (sessions.isTurnRunning(sessionId)) {
      return c.json(
        { error: "Cannot rewind while a turn is actively running. Cancel it first.", code: "TURN_ALREADY_RUNNING" },
        409
      );
    }
    const rewound = await checkpoints.rewindToCheckpoint(sessionId, checkpointId);
    sessions.emitRewound(sessionId, rewound);
    return c.json({ ok: true, rewound });
  });

  // ---------- Dev Server & Process Manager API ----------

  app.get("/api/processes/scripts", async (c) => {
    const parsed = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsed.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const result = await processes.inspectScripts(parsed.data);
    return c.json(result);
  });

  app.get("/api/processes", async (c) => {
    const projectRaw = c.req.query("project");
    let projectFilter: string | undefined;
    if (projectRaw !== undefined && projectRaw !== "") {
      const parsed = ProjectNameSchema.safeParse(projectRaw);
      if (!parsed.success) {
        return c.json({ error: "Invalid project name." }, 400);
      }
      projectFilter = parsed.data;
    }
    const list = await processes.list(projectFilter);
    return c.json({ processes: list });
  });

  app.post("/api/processes/start", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = StartProcessRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; "), details: parsed.error.issues },
        400
      );
    }
    const info = await processes.start(parsed.data);
    return c.json({ process: info }, 201);
  });

  app.post("/api/processes/:id/stop", async (c) => {
    const id = c.req.param("id");
    const info = await processes.stop(id);
    return c.json({ ok: true, process: info });
  });

  app.post("/api/processes/:id/restart", async (c) => {
    const id = c.req.param("id");
    const info = await processes.restart(id);
    return c.json({ ok: true, process: info });
  });

  app.get("/api/processes/:id/logs", (c) => {
    const id = c.req.param("id");
    const tailParsed = parseNonNegativeInt(c.req.query("tail"), 200);
    if (tailParsed === null || tailParsed > 500) {
      return c.json({ error: "Query parameter 'tail' must be an integer between 0 and 500." }, 400);
    }
    const result = processes.getLogs(id, tailParsed);
    return c.json(result);
  });

  app.get("/api/processes/:id/logs/stream", (c) => {
    const id = c.req.param("id");
    const tailParsed = parseNonNegativeInt(c.req.query("tail"), 100);
    if (tailParsed === null || tailParsed > 500) {
      return c.json({ error: "Query parameter 'tail' must be an integer between 0 and 500." }, 400);
    }

    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;

    // Validate process exists before opening stream headers
    processes.getLogs(id, 0);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let keepalive: Timer | undefined;

        const safeClose = () => {
          if (closed) return;
          closed = true;
          if (keepalive) clearInterval(keepalive);
          cleanup?.();
          cleanup = null;
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        const sendEvent = (eventName: string, data: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(
              encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
            );
          } catch {
            safeClose();
          }
        };

        const sub = processes.subscribeLogs(id, tailParsed, {
          onLog: (entry) => sendEvent("log", entry),
          onExit: (info) => {
            sendEvent("exit", info);
            safeClose();
          },
        });

        cleanup = () => sub.unsubscribe();

        for (const entry of sub.initialLogs) {
          sendEvent("log", entry);
        }

        if (sub.status !== "running") {
          sendEvent("done", { id, status: sub.status });
          safeClose();
          return;
        }

        keepalive = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          } catch {
            safeClose();
          }
        }, 15_000);

        c.req.raw.signal.addEventListener("abort", safeClose, { once: true });
      },
      cancel() {
        cleanup?.();
        cleanup = null;
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  // ---------- Visual Config API (.env / Rules / MCP) ----------

  app.get("/api/config/env", async (c) => {
    const parsedProject = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const file = c.req.query("file") ?? ".env";
    const result = await configManager.readEnv(parsedProject.data, file);
    return c.json(result);
  });

  app.put("/api/config/env", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    // Do NOT log rawBody or env values!
    if (
      rawBody &&
      typeof rawBody === "object" &&
      "file" in rawBody &&
      typeof (rawBody as { file?: unknown }).file === "string"
    ) {
      const candidateFile = (rawBody as { file: string }).file;
      if (candidateFile !== ".env" && candidateFile !== ".env.local" && candidateFile !== ".env.example") {
        return c.json(
          { error: "Only .env, .env.local, .env.example are allowed.", code: "ENV_FILE_FORBIDDEN" },
          403
        );
      }
    }
    const parsed = PutEnvRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const result = await configManager.writeEnv(
      parsed.data.project,
      parsed.data.file,
      parsed.data.entries
    );
    return c.json({ ok: true, ...result });
  });

  app.get("/api/config/rules", async (c) => {
    const parsedProject = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const rules = await configManager.listRules(parsedProject.data);
    return c.json({ project: parsedProject.data, rules });
  });

  app.put("/api/config/rules", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = PutRuleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues.map((i) => i.message).join("; ") },
        400
      );
    }
    const rule = await configManager.writeRule(
      parsed.data.project,
      parsed.data.path,
      parsed.data.content
    );
    return c.json({ ok: true, rule });
  });

  app.delete("/api/config/rules", async (c) => {
    let project = c.req.query("project");
    let path = c.req.query("path");
    if (!project || !path) {
      const rawBody = await c.req.json().catch(() => null);
      const parsed = DeleteRuleRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: "Parameters 'project' and 'path' are required." }, 400);
      }
      project = parsed.data.project;
      path = parsed.data.path;
    } else {
      const parsed = DeleteRuleRequestSchema.safeParse({ project, path });
      if (!parsed.success) {
        return c.json({ error: "Invalid rule delete parameters." }, 400);
      }
      project = parsed.data.project;
      path = parsed.data.path;
    }
    const result = await configManager.deleteRule(project, path);
    return c.json({ ok: true, ...result });
  });

  app.get("/api/config/mcp", async (c) => {
    const result = await configManager.readMcpConfig();
    return c.json(result);
  });

  app.put("/api/config/mcp", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object") {
      return c.json({ error: "Request body must be a valid JSON object." }, 400);
    }
    const result = await configManager.writeMcpConfig(rawBody);
    return c.json(result);
  });

  // ---------- v1.1: Project Skills API (.agent/skills/<name>/SKILL.md) ----------

  app.get("/api/config/skills", async (c) => {
    const parsedProject = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const skills = await configManager.listSkills(parsedProject.data);
    return c.json({ project: parsedProject.data, skills });
  });

  app.put("/api/config/skills", async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const parsed = PutSkillRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join("; ");
      const isTraversal =
        rawBody &&
        typeof rawBody === "object" &&
        "name" in rawBody &&
        typeof (rawBody as { name?: unknown }).name === "string" &&
        ((rawBody as { name: string }).name.includes("..") ||
          (rawBody as { name: string }).name.includes("/") ||
          (rawBody as { name: string }).name.includes("\\"));
      return c.json({ error: msg }, isTraversal ? 403 : 400);
    }
    const skill = await configManager.writeSkill(
      parsed.data.project,
      parsed.data.name,
      parsed.data.content
    );
    return c.json({ ok: true, skill });
  });

  app.delete("/api/config/skills", async (c) => {
    let project = c.req.query("project");
    let name = c.req.query("name");
    if (!project || !name) {
      const rawBody = await c.req.json().catch(() => null);
      if (rawBody && typeof rawBody === "object") {
        project = typeof (rawBody as { project?: unknown }).project === "string" ? (rawBody as { project: string }).project : undefined;
        name = typeof (rawBody as { name?: unknown }).name === "string" ? (rawBody as { name: string }).name : undefined;
      }
    }
    if (!project || !name) {
      return c.json({ error: "Parameters 'project' and 'name' are required." }, 400);
    }
    if (name.includes("..") || name.includes("/") || name.includes("\\")) {
      return c.json({ error: "Invalid skill name." }, 403);
    }
    const parsed = DeleteSkillRequestSchema.safeParse({ project, name });
    if (!parsed.success) {
      return c.json({ error: "Invalid skill delete parameters." }, 400);
    }
    const result = await configManager.deleteSkill(parsed.data.project, parsed.data.name);
    return c.json({ ok: true, ...result });
  });

  // ---------- v1.1: Artifacts API ----------

  app.get("/api/artifacts", async (c) => {
    const projectName = c.req.query("project");
    const parsedProject = ProjectNameSchema.safeParse(projectName);
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const { project, realPath } = await resolveProjectByRef({ project: parsedProject.data });
    const artifacts = await listArtifactsForProject(realPath);
    return c.json({ project: project.name, artifacts });
  });

  app.get("/api/artifacts/content", async (c) => {
    const projectName = c.req.query("project");
    const relPath = c.req.query("path");
    const parsedProject = ProjectNameSchema.safeParse(projectName);
    if (!parsedProject.success || !relPath) {
      return c.json({ error: "Query parameters 'project' and 'path' are required." }, 400);
    }
    const { project, realPath } = await resolveProjectByRef({ project: parsedProject.data });
    let resolved: { absPath: string; relPath: string };
    try {
      resolved = await resolveInProjectJail(realPath, relPath, {
        allowEmpty: false,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return c.json({ error: "Artifact not found." }, 404);
      }
      throw err;
    }

    const kind = artifactKindFromExt(resolved.relPath);
    if (!kind) {
      return c.json({ error: "Only Markdown (.md, .markdown) and Mermaid (.mmd, .mermaid) artifacts are allowed." }, 403);
    }

    const info = await stat(resolved.absPath);
    if (!info.isFile()) {
      return c.json({ error: "Target path is not a regular file." }, 400);
    }
    if (info.size > MAX_ARTIFACT_BYTES) {
      return c.json({ error: `Artifact exceeds ${MAX_ARTIFACT_BYTES} bytes limit.` }, 413);
    }

    const content = await readFile(resolved.absPath, "utf8");
    return c.json({
      project: project.name,
      path: resolved.relPath,
      name: resolved.relPath.split("/").pop() ?? resolved.relPath,
      kind,
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
    });
  });

  // ---------- v1.1: Live Preview Runtime Error Capture (strictly scoped CORS) ----------

  app.get("/api/preview/capture.js", (c) => {
    const rawProject = c.req.query("project");
    let defaultProject: string | undefined;
    if (rawProject) {
      const parsed = ProjectNameSchema.safeParse(rawProject);
      if (!parsed.success) {
        return c.json({ error: "Invalid project name." }, 400);
      }
      defaultProject = parsed.data;
    }
    setPreviewCorsHeaders((k, v) => c.header(k, v));
    c.header("Content-Type", "application/javascript; charset=utf-8");
    c.header("Cache-Control", "no-store");
    return c.body(renderPreviewCaptureScript(defaultProject), 200);
  });

  app.options("/api/preview/errors", (c) => {
    setPreviewCorsHeaders((k, v) => c.header(k, v));
    return c.body(null, 204);
  });

  app.post("/api/preview/errors", async (c) => {
    setPreviewCorsHeaders((k, v) => c.header(k, v));
    const parsedProject = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }

    const rawText = await c.req.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_PREVIEW_ERROR_BODY_BYTES) {
      return c.json({ error: "Payload too large." }, 413);
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return c.json({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = PreviewErrorInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, 400);
    }

    const entry = previewErrors.record(parsedProject.data, parsed.data);
    return c.json({ ok: true, error: entry }, 201);
  });

  app.get("/api/preview/errors", (c) => {
    setPreviewCorsHeaders((k, v) => c.header(k, v));
    const parsedProject = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const errors = previewErrors.list(parsedProject.data);
    return c.json({ project: parsedProject.data, errors, count: errors.length });
  });

  app.delete("/api/preview/errors", (c) => {
    setPreviewCorsHeaders((k, v) => c.header(k, v));
    const parsedProject = ProjectNameSchema.safeParse(c.req.query("project"));
    if (!parsedProject.success) {
      return c.json({ error: "Valid query parameter 'project' is required." }, 400);
    }
    const cleared = previewErrors.clear(parsedProject.data);
    return c.json({ ok: true, project: parsedProject.data, cleared });
  });

  app.get("/api/preview/ports", async (c) => {
    const runningList = await processes.list();
    const trackedPorts: number[] = [];
    for (const proc of runningList) {
      if (proc.status !== "running") continue;
      for (const port of proc.detectedPorts) {
        trackedPorts.push(port);
      }
    }
    const ports = await detectListeningDevPorts(trackedPorts, getBridgePort());
    return c.json({ ports });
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
        // Includes full unresolved permission payloads so reconnects/tab switches never lose prompts.
        const pendingPermissions = sessions.getPendingPermissions(sessionId);
        const model = sessions.getSessionModel(sessionId);
        const executionMode = sessions.getExecutionMode();
        hub.replayAndSubscribe(
          sessionId,
          ws,
          lastEventId,
          sessions.getSessionStatus(sessionId),
          pendingPermissions.map((p) => p.requestId),
          pendingPermissions,
          model,
          executionMode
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

  // ---------- Same-Origin Dev Server Preview Proxy (/preview/:port/*) ----------

  app.all("/*", async (c, next) => {
    const url = new URL(c.req.url);
    const bridgePort = getBridgePort();

    const previewMatch = matchPreviewPath(url.pathname);
    if (previewMatch) {
      const parsedPort = parsePreviewPort(previewMatch.portRaw, bridgePort);
      if (!parsedPort.ok) {
        return c.json({ error: parsedPort.error }, parsedPort.status);
      }
      if (!previewMatch.hasTrailingSlash) {
        return c.redirect(`/preview/${parsedPort.port}/${url.search}`, 307);
      }
      return proxyHttpToPort(
        c.req.raw,
        parsedPort.port,
        previewMatch.restPath || "/",
        url.search
      );
    }

    if (url.pathname === "/preview") {
      return c.json({ error: "Specify a dev server port: /preview/<port>/" }, 400);
    }

    if (!isIdeOwnedPath(url.pathname, config.appDistDir)) {
      const refererPort = extractPreviewPortFromReferer(
        c.req.header("referer") ?? null,
        bridgePort
      );
      if (refererPort !== null) {
        return proxyHttpToPort(c.req.raw, refererPort, url.pathname, url.search);
      }
    }

    return next();
  });

  // ---------- Static Assets / Placeholder Fallback ----------
  // Belt-and-suspenders guard: /api/* and /preview/* must never fall through to SPA index.html.
  const indexHtmlPath = join(config.appDistDir, "index.html");
  const hasBuiltApp = existsSync(indexHtmlPath);

  const rejectReservedPath = (path: string) => {
    if (path === "/api" || path.startsWith("/api/")) {
      return { status: 404 as const, error: "API route not found." };
    }
    if (path === "/preview" || path.startsWith("/preview/")) {
      return { status: 400 as const, error: "Preview proxy route did not match a valid port." };
    }
    return null;
  };

  if (hasBuiltApp) {
    const relativeDist = relative(process.cwd(), config.appDistDir) || ".";
    app.get("/*", async (c, next) => {
      const blocked = rejectReservedPath(c.req.path);
      if (blocked) return c.json({ error: blocked.error }, blocked.status);
      await next();
    });
    app.get("/*", serveStatic({ root: relativeDist }));
    app.get("/*", async (c) => {
      const blocked = rejectReservedPath(c.req.path);
      if (blocked) return c.json({ error: blocked.error }, blocked.status);
      const html = await readFile(indexHtmlPath, "utf8");
      return c.html(html);
    });
  } else {
    app.get("/*", (c) => {
      const blocked = rejectReservedPath(c.req.path);
      if (blocked) return c.json({ error: blocked.error }, blocked.status);
      return c.html(renderPlaceholderHtml(config));
    });
  }

  return app;
}
