import { homedir } from "node:os";
import { resolve } from "node:path";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface BridgeConfig {
  port: number;
  host: string;
  projectsRoot: string;
  dbPath: string;
  checkpointsDir: string;
  appDistDir: string;
  agyBin: string;
  permissionTimeoutMs: number;
  turnTimeoutMs: number;
  usageCacheTtlMs: number;
  authCacheTtlMs: number;
  maxFileBytes: number;
  maxRunningProcesses: number;
  mcpConfigPath: string;
  circuitBreakerThreshold: number;
  circuitBreakerCooldownMs: number;
  maxPromptsPerSession: number;
}

export function loadConfig(): BridgeConfig {
  const home = process.env.HOME || homedir();
  const repoRoot = resolve(import.meta.dir, "../..");

  return {
    port: parsePositiveInt(process.env.PORT, 8787),
    host: process.env.HOST || "0.0.0.0",
    projectsRoot: resolve(process.env.PROJECTS_ROOT || "/home/vscode/projects"),
    dbPath: resolve(process.env.BRIDGE_DB_PATH || `${home}/.mobile-agy-ide/state.db`),
    checkpointsDir: resolve(process.env.CHECKPOINTS_DIR || `${home}/.mobile-agy-ide/checkpoints`),
    appDistDir: resolve(process.env.APP_DIST_DIR || `${repoRoot}/app/dist`),
    agyBin: process.env.AGY_BIN || "agy",
    permissionTimeoutMs: parsePositiveInt(process.env.PERMISSION_TIMEOUT_MS, 5 * 60_000),
    turnTimeoutMs: parsePositiveInt(process.env.TURN_TIMEOUT_MS, 5 * 60_000),
    usageCacheTtlMs: parsePositiveInt(process.env.USAGE_CACHE_TTL_MS, 60_000),
    authCacheTtlMs: parsePositiveInt(process.env.AUTH_CACHE_TTL_MS, 15_000),
    maxFileBytes: parsePositiveInt(process.env.MAX_FILE_BYTES, 2 * 1024 * 1024),
    maxRunningProcesses: parsePositiveInt(process.env.MAX_RUNNING_PROCESSES, 3),
    mcpConfigPath: resolve(process.env.MCP_CONFIG_PATH || `${home}/.gemini/config/mcp_config.json`),
    circuitBreakerThreshold: parsePositiveInt(process.env.CIRCUIT_BREAKER_THRESHOLD, 3),
    circuitBreakerCooldownMs: parsePositiveInt(process.env.CIRCUIT_BREAKER_COOLDOWN_MS, 30_000),
    maxPromptsPerSession: parsePositiveInt(process.env.MAX_PROMPTS_PER_SESSION, 100),
  };
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi;

export function redactSensitive(input: string): string {
  return input
    .replace(EMAIL_RE, "[redacted-email]")
    .replace(BEARER_RE, "Bearer [redacted-token]");
}

/**
 * Returns a copy of process.env with PORT removed so spawned `agy` and
 * project dev servers never collide with the bridge's listening port (8787).
 */
export function childEnvWithoutPort(
  extra?: Record<string, string | undefined>
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  if (!extra || !Object.prototype.hasOwnProperty.call(extra, "PORT")) {
    delete env.PORT;
  }
  return env;
}
