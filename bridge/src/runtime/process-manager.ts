import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { childEnvWithoutPort } from "../config.ts";
import { resolveProjectDir } from "../fs/jail.ts";
import type {
  ManagedProcessInfo,
  ManagedProcessStatus,
  ProcessLogEntry,
  ProcessScriptSuggestion,
  ProcessScriptsResponse,
} from "../types.ts";

const MAX_LOG_LINES = 500;
const MAX_LINE_CHARS = 2000;
const MAX_RECENT_EXITED = 15;
const STOP_GRACE_MS = 3000;
const KILL_CONFIRM_MS = 1000;
const MAX_DETECTED_PORTS = 10;
const MAX_PACKAGE_JSON_BYTES = 512 * 1024;

const SCRIPT_PRIORITY = ["dev", "start", "serve", "preview", "build", "test", "lint", "typecheck"];
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Generates a working static file server command preferring Bun (always installed in the
 * Devbox image, no auto-bundling of vanilla HTML/CSS/JS sites, strict path-traversal guard).
 */
export function buildStaticServerCommand(
  port = 8000,
  runtimes?: { hasBun?: boolean; hasPython3?: boolean }
): { command: string; hint: string } {
  const hasBun = runtimes?.hasBun ?? Boolean(Bun.which("bun"));
  const hasPython3 = runtimes?.hasPython3 ?? Boolean(Bun.which("python3"));

  if (hasBun) {
    // Double-quotes only inside JS so the command works cleanly inside sh -c "..." or single quotes.
    const js = [
      'const path=require("node:path");',
      "const root=process.cwd();",
      'const MIME={".html":"text/html; charset=utf-8",".htm":"text/html; charset=utf-8",".css":"text/css; charset=utf-8",".js":"text/javascript; charset=utf-8",".mjs":"text/javascript; charset=utf-8",".json":"application/json; charset=utf-8",".svg":"image/svg+xml",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".gif":"image/gif",".webp":"image/webp",".ico":"image/x-icon",".woff":"font/woff",".woff2":"font/woff2",".ttf":"font/ttf",".txt":"text/plain; charset=utf-8",".xml":"application/xml",".wasm":"application/wasm",".map":"application/json"};',
      `const srv=Bun.serve({port:${port},hostname:"127.0.0.1",async fetch(req){`,
      'const u=new URL(req.url);let p="/";',
      'try{p=decodeURIComponent(u.pathname);}catch{return new Response("Bad Request",{status:400});}',
      'if(p.includes("\\0"))return new Response("Bad Request",{status:400});',
      'const rel=p==="/"||p.endsWith("/")?p+"index.html":p;',
      'const fp=path.resolve(root,"."+rel);',
      'if(fp!==root&&!fp.startsWith(root+path.sep))return new Response("Forbidden",{status:403});',
      'const f=Bun.file(fp);',
      'if(!(await f.exists()))return new Response("Not Found",{status:404});',
      'const ext=path.extname(fp).toLowerCase();',
      'return new Response(f,{headers:{"Content-Type":MIME[ext]||f.type||"application/octet-stream"}});',
      "}});",
      'console.log("Static server listening on http://localhost:"+srv.port);',
    ].join("");
    return {
      command: `bun -e '${js}'`,
      hint: `Bun static server on :${port}`,
    };
  }

  if (hasPython3) {
    return {
      command: `python3 -m http.server ${port} --bind 127.0.0.1`,
      hint: `Python static server on :${port}`,
    };
  }

  return {
    command: `bun -e 'const s=Bun.serve({port:${port},hostname:"127.0.0.1",fetch:()=>new Response("OK")});console.log("http://localhost:"+s.port);'`,
    hint: `Static server on :${port}`,
  };
}

const PORT_PATTERNS: RegExp[] = [
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d{2,5})/gi,
  /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/gi,
  /(?:listening|started|running|ready|serving)(?:\s+on|\s+at)?(?:\s+port)?\s+(\d{4,5})\b/gi,
  /\bport\s*[:=]\s*(\d{4,5})\b/gi,
];

export class ProcessManagerError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "ProcessManagerError";
    this.code = code;
    this.status = status;
  }
}

export interface LogListener {
  onLog: (entry: ProcessLogEntry) => void;
  onExit: (info: ManagedProcessInfo) => void;
}

interface InternalProcess {
  id: string;
  project: string;
  projectRealRoot: string;
  label: string;
  command: string;
  script?: string;
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  pid: number;
  status: ManagedProcessStatus;
  startedAt: string;
  exitedAt: string | null;
  exitCode: number | null;
  signal: string | null;
  stopRequested: boolean;
  detectedPorts: number[];
  logs: ProcessLogEntry[];
  nextSeq: number;
  listeners: Set<LogListener>;
  exitPromise: Promise<void>;
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function clampLine(text: string): string {
  const cleaned = stripAnsi(text).replace(/\r$/, "");
  if (cleaned.length <= MAX_LINE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_LINE_CHARS)}…[truncated]`;
}

function extractPortsFromLine(line: string): number[] {
  const found = new Set<number>();
  for (const re of PORT_PATTERNS) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(line)) !== null) {
      const raw = match[1];
      if (!raw) continue;
      const port = Number.parseInt(raw, 10);
      if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
        found.add(port);
      }
    }
  }
  return Array.from(found);
}

/**
 * Reads live RSS (VmRSS in KiB -> MiB) safely from /proc/<pid>/status.
 * Sums any living processes belonging to the same process group (pgid === pid)
 * so wrapper commands like `bun run dev` reflect child Vite/Node memory accurately.
 */
async function readProcessGroupRssMiB(leaderPid: number): Promise<number> {
  if (!Number.isInteger(leaderPid) || leaderPid <= 0) return 0;

  const pidsToCheck = new Set<number>([leaderPid]);

  try {
    const entries = await readdir("/proc");
    const scanPromises: Promise<void>[] = [];
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number.parseInt(entry, 10);
      if (pid === leaderPid) continue;
      scanPromises.push(
        readFile(`/proc/${pid}/stat`, "utf8")
          .then((statText) => {
            // Comm field is wrapped in parentheses and may contain spaces; slice after last ')'
            const closeIdx = statText.lastIndexOf(")");
            if (closeIdx === -1) return;
            const fields = statText.slice(closeIdx + 2).trim().split(/\s+/);
            // fields[0]=state, fields[1]=ppid, fields[2]=pgrp
            const pgrp = Number.parseInt(fields[2] ?? "", 10);
            if (pgrp === leaderPid) {
              pidsToCheck.add(pid);
            }
          })
          .catch(() => undefined)
      );
    }
    await Promise.all(scanPromises);
  } catch {
    // Fallback to checking only leaderPid when /proc cannot be enumerated
  }

  let totalKiB = 0;
  for (const pid of pidsToCheck) {
    try {
      const statusText = await readFile(`/proc/${pid}/status`, "utf8");
      const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(statusText);
      if (match?.[1]) {
        totalKiB += Number.parseInt(match[1], 10);
      }
    } catch {
      // Process exited during read; ignore safely
    }
  }

  return Number((totalKiB / 1024).toFixed(2));
}

async function isProcessGroupAlive(pgid: number): Promise<boolean> {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    // Signal 0 tests whether any entry exists in process group -pgid
    process.kill(-pgid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means group exists but not owned by us (still alive)
    return code === "EPERM";
  }

  // Under containers without a subreaper PID 1 (e.g. `sleep infinity`),
  // dead grandchildren stay as zombies (`State: Z`) in /proc. Only treat
  // non-zombie members of pgid as actually alive.
  try {
    const entries = await readdir("/proc");
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const statText = await readFile(`/proc/${entry}/stat`, "utf8");
        const closeIdx = statText.lastIndexOf(")");
        if (closeIdx === -1) continue;
        const fields = statText.slice(closeIdx + 2).trim().split(/\s+/);
        const state = fields[0];
        const pgrp = Number.parseInt(fields[2] ?? "", 10);
        if (pgrp === pgid && state !== "Z" && state !== "X") {
          return true;
        }
      } catch {
        // Process disappeared mid-read
      }
    }
    return false;
  } catch {
    return true;
  }
}

function sendGroupSignal(pgid: number, proc: Bun.Subprocess<"ignore", "pipe", "pipe">, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      // Already exited
    }
  }
}

async function waitForExitOrGroupGone(
  pgid: number,
  exitPromise: Promise<void>,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let leaderExited = false;
  exitPromise.then(() => {
    leaderExited = true;
  });

  while (Date.now() < deadline) {
    if (leaderExited && !(await isProcessGroupAlive(pgid))) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  return leaderExited && !(await isProcessGroupAlive(pgid));
}

export class ProcessManager {
  private readonly projectsRoot: string;
  private readonly maxRunning: number;
  private readonly processes = new Map<string, InternalProcess>();

  constructor(projectsRoot: string, maxRunning = 3) {
    this.projectsRoot = projectsRoot;
    this.maxRunning = maxRunning;
  }

  private async resolveProject(projectName: string): Promise<string> {
    const candidate = join(this.projectsRoot, projectName);
    try {
      return await resolveProjectDir(this.projectsRoot, candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new ProcessManagerError("PROJECT_NOT_FOUND", `Project '${projectName}' not found.`, 404);
      }
      throw err;
    }
  }

  private runningCount(): number {
    let count = 0;
    for (const p of this.processes.values()) {
      if (p.status === "running") count += 1;
    }
    return count;
  }

  private pruneExited(): void {
    const exited = Array.from(this.processes.values())
      .filter((p) => p.status !== "running")
      .sort((a, b) => (b.exitedAt ?? b.startedAt).localeCompare(a.exitedAt ?? a.startedAt));

    for (const extra of exited.slice(MAX_RECENT_EXITED)) {
      this.processes.delete(extra.id);
    }
  }

  private pushLog(entry: InternalProcess, stream: "stdout" | "stderr", rawLine: string): void {
    const line = clampLine(rawLine);
    const ports = extractPortsFromLine(line);
    for (const port of ports) {
      if (!entry.detectedPorts.includes(port) && entry.detectedPorts.length < MAX_DETECTED_PORTS) {
        entry.detectedPorts.push(port);
        entry.detectedPorts.sort((a, b) => a - b);
      }
    }

    const logItem: ProcessLogEntry = {
      seq: entry.nextSeq++,
      ts: new Date().toISOString(),
      stream,
      line,
    };

    entry.logs.push(logItem);
    if (entry.logs.length > MAX_LOG_LINES) {
      entry.logs.splice(0, entry.logs.length - MAX_LOG_LINES);
    }

    for (const listener of entry.listeners) {
      try {
        listener.onLog(logItem);
      } catch {
        // Ignore broken subscriber
      }
    }
  }

  private pumpStream(
    entry: InternalProcess,
    stream: "stdout" | "stderr",
    readable: ReadableStream<Uint8Array> | null
  ): Promise<void> {
    if (!readable) return Promise.resolve();
    const decoder = new TextDecoder();
    const reader = readable.getReader();
    let buffer = "";

    return (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let nlIdx = buffer.indexOf("\n");
          while (nlIdx !== -1) {
            const line = buffer.slice(0, nlIdx);
            buffer = buffer.slice(nlIdx + 1);
            this.pushLog(entry, stream, line);
            nlIdx = buffer.indexOf("\n");
          }

          // Guard against huge lines without newline
          if (buffer.length > MAX_LINE_CHARS * 2) {
            this.pushLog(entry, stream, buffer);
            buffer = "";
          }
        }
        buffer += decoder.decode();
        if (buffer.length > 0) {
          this.pushLog(entry, stream, buffer);
        }
      } catch {
        // Stream aborted on shutdown/kill
      } finally {
        reader.releaseLock();
      }
    })();
  }

  private async toInfo(entry: InternalProcess): Promise<ManagedProcessInfo> {
    const rssMiB = entry.status === "running" ? await readProcessGroupRssMiB(entry.pid) : 0;
    return {
      id: entry.id,
      project: entry.project,
      label: entry.label,
      command: entry.command,
      ...(entry.script ? { script: entry.script } : {}),
      pid: entry.pid,
      status: entry.status,
      startedAt: entry.startedAt,
      exitedAt: entry.exitedAt,
      exitCode: entry.exitCode,
      signal: entry.signal,
      rssMiB,
      detectedPorts: [...entry.detectedPorts],
    };
  }

  async inspectScripts(projectName: string): Promise<ProcessScriptsResponse> {
    const realRoot = await this.resolveProject(projectName);
    const stackHints = new Set<string>();
    const scripts: ProcessScriptSuggestion[] = [];
    let hasPackageJson = false;

    const pkgPath = join(realRoot, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const info = await stat(pkgPath);
        if (info.isFile() && info.size <= MAX_PACKAGE_JSON_BYTES) {
          const raw = await readFile(pkgPath, "utf8");
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          hasPackageJson = true;

          const deps = {
            ...(parsed.dependencies && typeof parsed.dependencies === "object"
              ? (parsed.dependencies as Record<string, unknown>)
              : {}),
            ...(parsed.devDependencies && typeof parsed.devDependencies === "object"
              ? (parsed.devDependencies as Record<string, unknown>)
              : {}),
          };
          if ("vite" in deps) stackHints.add("Vite");
          if ("next" in deps) stackHints.add("Next.js");
          if ("react" in deps) stackHints.add("React");
          if (
            existsSync(join(realRoot, "bun.lock")) ||
            existsSync(join(realRoot, "bun.lockb")) ||
            "bun-types" in deps
          ) {
            stackHints.add("Bun");
          }

          if (parsed.scripts && typeof parsed.scripts === "object") {
            const entries = Object.entries(parsed.scripts as Record<string, unknown>).filter(
              ([name, val]) =>
                typeof val === "string" &&
                val.trim().length > 0 &&
                /^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/.test(name)
            ) as Array<[string, string]>;

            entries.sort(([a], [b]) => {
              const ia = SCRIPT_PRIORITY.indexOf(a);
              const ib = SCRIPT_PRIORITY.indexOf(b);
              if (ia !== -1 && ib !== -1) return ia - ib;
              if (ia !== -1) return -1;
              if (ib !== -1) return 1;
              return a.localeCompare(b);
            });

            for (const [name, rawCmd] of entries) {
              if (rawCmd.includes("vite")) stackHints.add("Vite");
              if (rawCmd.includes("next")) stackHints.add("Next.js");
              if (rawCmd.includes("bun")) stackHints.add("Bun");
              scripts.push({
                name,
                command: `bun run ${name}`,
                source: "package.json",
                hint: rawCmd.slice(0, 80),
              });
            }
          }
        }
      } catch {
        // Malformed package.json: degrade gracefully
      }
    }

    const hasPyProject = existsSync(join(realRoot, "pyproject.toml"));
    const hasRequirements = existsSync(join(realRoot, "requirements.txt"));
    const hasPyEntry =
      existsSync(join(realRoot, "main.py")) ||
      existsSync(join(realRoot, "app.py")) ||
      existsSync(join(realRoot, "manage.py"));

    if (hasPyProject || hasRequirements || hasPyEntry) {
      stackHints.add("Python");
      let pyMeta = "";
      if (hasRequirements) {
        pyMeta += await readFile(join(realRoot, "requirements.txt"), "utf8").catch(() => "");
      }
      if (hasPyProject) {
        pyMeta += "\n" + (await readFile(join(realRoot, "pyproject.toml"), "utf8").catch(() => ""));
      }
      const lower = pyMeta.toLowerCase();
      if (lower.includes("fastapi")) stackHints.add("FastAPI");
      if (lower.includes("flask")) stackHints.add("Flask");

      if (scripts.length === 0) {
        const staticPreset = buildStaticServerCommand(8000);
        scripts.push({
          name: "static",
          command: staticPreset.command,
          source: "stack",
          hint: staticPreset.hint,
        });
      }
    } else if (!hasPackageJson && existsSync(join(realRoot, "index.html"))) {
      const staticPreset = buildStaticServerCommand(8000);
      scripts.push({
        name: "static",
        command: staticPreset.command,
        source: "stack",
        hint: staticPreset.hint,
      });
    }

    return {
      project: projectName,
      hasPackageJson,
      stackHints: Array.from(stackHints),
      scripts,
    };
  }

  async list(projectFilter?: string): Promise<ManagedProcessInfo[]> {
    const items = Array.from(this.processes.values()).filter(
      (p) => !projectFilter || p.project === projectFilter
    );
    items.sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (a.status !== "running" && b.status === "running") return 1;
      return b.startedAt.localeCompare(a.startedAt);
    });
    return Promise.all(items.map((entry) => this.toInfo(entry)));
  }

  async start(input: {
    project: string;
    script?: string;
    command?: string;
    label?: string;
  }): Promise<ManagedProcessInfo> {
    if (this.runningCount() >= this.maxRunning) {
      throw new ProcessManagerError(
        "MAX_PROCESSES_REACHED",
        `Limit of ${this.maxRunning} concurrent dev processes reached. Stop one before starting another.`,
        429
      );
    }

    const projectRealRoot = await this.resolveProject(input.project);
    let spawnArgs: string[];
    let displayCommand: string;
    let label: string;
    let scriptName: string | undefined;

    if (input.script) {
      const inspected = await this.inspectScripts(input.project);
      const found = inspected.scripts.find(
        (s) => s.source === "package.json" && s.name === input.script
      );
      if (!found) {
        throw new ProcessManagerError(
          "SCRIPT_NOT_FOUND",
          `Script '${input.script}' was not found in package.json.`,
          404
        );
      }
      scriptName = found.name;
      spawnArgs = ["bun", "run", found.name];
      displayCommand = `bun run ${found.name}`;
      label = input.label || found.name;
    } else if (input.command) {
      spawnArgs = ["sh", "-c", input.command];
      displayCommand = input.command;
      label = input.label || input.command.slice(0, 32);
    } else {
      throw new ProcessManagerError("INVALID_REQUEST", "Provide either 'script' or 'command'.", 400);
    }

    const id = `proc_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`;
    const startedAt = new Date().toISOString();

    const proc = Bun.spawn(spawnArgs, {
      cwd: projectRealRoot,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
      env: childEnvWithoutPort({
        FORCE_COLOR: "0",
        NO_COLOR: "1",
      }),
    });

    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((r) => {
      resolveExit = r;
    });

    const entry: InternalProcess = {
      id,
      project: input.project,
      projectRealRoot,
      label,
      command: displayCommand,
      script: scriptName,
      proc,
      pid: proc.pid,
      status: "running",
      startedAt,
      exitedAt: null,
      exitCode: null,
      signal: null,
      stopRequested: false,
      detectedPorts: [],
      logs: [],
      nextSeq: 1,
      listeners: new Set(),
      exitPromise,
    };

    this.processes.set(id, entry);

    const stdoutDone = this.pumpStream(entry, "stdout", proc.stdout);
    const stderrDone = this.pumpStream(entry, "stderr", proc.stderr);

    proc.exited
      .then(async (code) => {
        // Wait briefly for trailing stdout/stderr lines before broadcasting exit
        await Promise.race([
          Promise.all([stdoutDone, stderrDone]),
          new Promise((r) => setTimeout(r, 300)),
        ]);

        entry.exitCode = code;
        entry.signal = proc.signalCode !== null && proc.signalCode !== undefined ? String(proc.signalCode) : null;
        entry.exitedAt = new Date().toISOString();
        entry.status = entry.stopRequested
          ? "stopped"
          : code === 0
            ? "exited"
            : "failed";

        resolveExit();
        this.pruneExited();

        const info = await this.toInfo(entry);
        for (const listener of entry.listeners) {
          try {
            listener.onExit(info);
          } catch {
            // ignore
          }
        }
        entry.listeners.clear();
      })
      .catch(() => {
        entry.exitedAt = new Date().toISOString();
        entry.status = entry.stopRequested ? "stopped" : "failed";
        resolveExit();
        entry.listeners.clear();
      });

    return this.toInfo(entry);
  }

  async stop(id: string): Promise<ManagedProcessInfo> {
    const entry = this.processes.get(id);
    if (!entry) {
      throw new ProcessManagerError("PROCESS_NOT_FOUND", `Process '${id}' not found.`, 404);
    }

    if (entry.status !== "running") {
      return this.toInfo(entry);
    }

    entry.stopRequested = true;
    sendGroupSignal(entry.pid, entry.proc, "SIGTERM");

    const cleanExit = await waitForExitOrGroupGone(entry.pid, entry.exitPromise, STOP_GRACE_MS);
    if (!cleanExit) {
      sendGroupSignal(entry.pid, entry.proc, "SIGKILL");
      await waitForExitOrGroupGone(entry.pid, entry.exitPromise, KILL_CONFIRM_MS);
    }

    if (entry.status === "running") {
      entry.status = "stopped";
      entry.exitedAt = new Date().toISOString();
    }

    return this.toInfo(entry);
  }

  async restart(id: string): Promise<ManagedProcessInfo> {
    const entry = this.processes.get(id);
    if (!entry) {
      throw new ProcessManagerError("PROCESS_NOT_FOUND", `Process '${id}' not found.`, 404);
    }

    const params = {
      project: entry.project,
      label: entry.label,
      ...(entry.script ? { script: entry.script } : { command: entry.command }),
    };

    await this.stop(id);
    return this.start(params);
  }

  getLogs(id: string, tail = 200): { id: string; status: ManagedProcessStatus; logs: ProcessLogEntry[]; detectedPorts: number[] } {
    const entry = this.processes.get(id);
    if (!entry) {
      throw new ProcessManagerError("PROCESS_NOT_FOUND", `Process '${id}' not found.`, 404);
    }
    const clampedTail = Math.max(0, Math.min(MAX_LOG_LINES, Math.floor(tail)));
    const logs = clampedTail === 0 ? [] : entry.logs.slice(-clampedTail);
    return {
      id: entry.id,
      status: entry.status,
      logs,
      detectedPorts: [...entry.detectedPorts],
    };
  }

  subscribeLogs(
    id: string,
    tail: number,
    listener: LogListener
  ): { initialLogs: ProcessLogEntry[]; status: ManagedProcessStatus; unsubscribe: () => void } {
    const entry = this.processes.get(id);
    if (!entry) {
      throw new ProcessManagerError("PROCESS_NOT_FOUND", `Process '${id}' not found.`, 404);
    }
    const clampedTail = Math.max(0, Math.min(MAX_LOG_LINES, Math.floor(tail)));
    const initialLogs = clampedTail === 0 ? [] : entry.logs.slice(-clampedTail);

    if (entry.status === "running") {
      entry.listeners.add(listener);
    }

    return {
      initialLogs,
      status: entry.status,
      unsubscribe: () => {
        entry.listeners.delete(listener);
      },
    };
  }

  async stopProject(projectName: string): Promise<number> {
    const matches = Array.from(this.processes.values()).filter((p) => p.project === projectName);
    let stoppedCount = 0;
    for (const entry of matches) {
      if (entry.status === "running") {
        await this.stop(entry.id).catch(() => undefined);
        stoppedCount += 1;
      }
      this.processes.delete(entry.id);
    }
    return stoppedCount;
  }

  async shutdown(): Promise<void> {
    const running = Array.from(this.processes.values()).filter((p) => p.status === "running");
    await Promise.allSettled(running.map((p) => this.stop(p.id)));
  }
}
