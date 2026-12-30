import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { childEnvWithoutPort, redactSensitive } from "../config.ts";
import type { ActiveModelInfo, ModelOption, UsageResponse } from "../types.ts";

const EFFORT_LABELS: Record<string, string> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

function normalizeEffortLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!cleaned) return null;
  if (cleaned === "extrahigh" || cleaned === "xhigh") return "Extra High";
  return EFFORT_LABELS[cleaned] ?? raw.trim();
}

/**
 * Splits an `agy` model ID/label (e.g. `gemini-helium-high` / `Gemini Helium (High)`)
 * into family + human-readable effort without fabricating missing values.
 */
export function parseModelDisplay(
  rawId: string | null | undefined,
  rawLabel?: string | null,
  rawEffort?: string | null
): ActiveModelInfo {
  const id = typeof rawId === "string" && rawId.trim() ? rawId.trim() : null;
  const label = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : null;

  if (!id && !label) {
    return {
      id: null,
      label: "Default model",
      family: null,
      effort: normalizeEffortLabel(rawEffort),
    };
  }

  let family: string | null = null;
  let effort = normalizeEffortLabel(rawEffort);

  const labelToParse = label ?? id!;
  const parenMatch = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(labelToParse);
  if (parenMatch?.[1] && parenMatch[2]) {
    family = parenMatch[1].trim();
    if (!effort) effort = normalizeEffortLabel(parenMatch[2]);
  } else if (label) {
    family = label;
  }

  if (id) {
    const idEffortMatch = /-(none|low|medium|high|xhigh|max)$/i.exec(id);
    if (idEffortMatch?.[1]) {
      if (!effort) effort = normalizeEffortLabel(idEffortMatch[1]);
      if (!family) {
        const stem = id.slice(0, idEffortMatch.index).replace(/-/g, " ");
        family = stem.replace(/\b\w/g, (ch) => ch.toUpperCase());
      }
    }
  }

  const displayLabel = label ?? (family && effort ? `${family} (${effort})` : family ?? id!);
  return {
    id,
    label: displayLabel,
    family: family ?? displayLabel,
    effort,
  };
}

export function parseAgyModelsOutput(stdout: string): ModelOption[] {
  const results: ModelOption[] = [];
  const seen = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^fetching\b/i.test(trimmed) || /^available\b/i.test(trimmed)) continue;
    const parts = trimmed.split(/\t+/);
    const id = parts[0]?.trim() ?? "";
    if (!id || !/^[a-zA-Z0-9._:-]+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const rawName = parts.slice(1).join(" ").trim() || id;
    const parsed = parseModelDisplay(id, rawName);
    results.push({
      id,
      name: parsed.label,
      family: parsed.family ?? parsed.label,
      effort: parsed.effort,
    });
  }
  return results;
}

/**
 * Safely reads only model/effort keys from local agy settings.json if present.
 * Never returns or logs tokens, keys, emails, or arbitrary config fields.
 */
export function readConfiguredModelFromSettings(homeDir?: string): ActiveModelInfo | null {
  const home = homeDir || process.env.HOME || homedir();
  const candidates = [
    join(home, ".gemini", "antigravity-cli", "settings.json"),
    join(home, ".gemini", "settings.json"),
    join(home, ".gemini", "config", "config.json"),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
      const modelVal = raw.model;
      if (typeof modelVal === "string" && modelVal.trim()) {
        const effortVal = typeof raw.effort === "string" ? raw.effort : null;
        return parseModelDisplay(modelVal, null, effortVal);
      }
      if (modelVal && typeof modelVal === "object" && !Array.isArray(modelVal)) {
        const m = modelVal as Record<string, unknown>;
        const id = typeof m.id === "string" ? m.id : null;
        const name = typeof m.name === "string" ? m.name : typeof m.label === "string" ? m.label : null;
        const effort = typeof m.effort === "string" ? m.effort : typeof raw.effort === "string" ? raw.effort : null;
        if (id || name) {
          return parseModelDisplay(id, name, effort);
        }
      }
    } catch {
      // Ignore unreadable/malformed settings file
    }
  }
  return null;
}

export interface AgyCliServiceOptions {
  agyBin: string;
  authCacheTtlMs: number;
  usageCacheTtlMs: number;
  commandTimeoutMs?: number;
}

interface AuthCacheEntry {
  authenticated: boolean;
  expiresAt: number;
}

interface UsageCacheEntry {
  value: UsageResponse;
  expiresAtMs: number;
}

async function runCommandWithTimeout(
  cmd: string[],
  timeoutMs: number
): Promise<{ exitCode: number; stdout: string }> {
  const proc = Bun.spawn(cmd, {
    env: childEnvWithoutPort(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    detached: true,
  });

  let timer: Timer | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        // Kill the entire process group cleanly so CLI children never linger
        process.kill(-proc.pid, "SIGKILL");
      } catch {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore kill race
        }
      }
      reject(new Error(`Command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    const [stdout, exitCode] = await Promise.race([
      Promise.all([new Response(proc.stdout).text(), proc.exited]),
      timeout,
    ]);
    return { exitCode, stdout };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class AgyCliService {
  private readonly agyBin: string;
  private readonly authCacheTtlMs: number;
  private readonly usageCacheTtlMs: number;
  private readonly commandTimeoutMs: number;

  private authCache: AuthCacheEntry | null = null;
  private authInFlight: Promise<boolean> | null = null;
  private authGeneration = 0;

  private usageCache: UsageCacheEntry | null = null;
  private usageInFlight: Promise<UsageResponse> | null = null;
  private usageGeneration = 0;

  private modelsCache: { value: ModelOption[]; expiresAtMs: number } | null = null;
  private modelsInFlight: Promise<ModelOption[]> | null = null;

  constructor(options: AgyCliServiceOptions) {
    this.agyBin = options.agyBin;
    this.authCacheTtlMs = options.authCacheTtlMs;
    this.usageCacheTtlMs = options.usageCacheTtlMs;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 25_000;
  }

  invalidateAuthCache(): void {
    this.authGeneration += 1;
    this.authCache = null;
    this.authInFlight = null;
  }

  invalidateUsageCache(): void {
    this.usageGeneration += 1;
    this.usageCache = null;
    this.usageInFlight = null;
  }

  /**
   * Returns boolean only. Discards CLI stdout/stderr so the signed-in email is never exposed.
   */
  async isAuthenticated(options?: { force?: boolean }): Promise<boolean> {
    const now = Date.now();
    if (!options?.force && this.authCache && now < this.authCache.expiresAt) {
      return this.authCache.authenticated;
    }
    if (!options?.force && this.authInFlight) {
      return this.authInFlight;
    }

    const gen = this.authGeneration;
    let task!: Promise<boolean>;
    task = (async () => {
      try {
        const { exitCode } = await runCommandWithTimeout(
          [this.agyBin, "login", "--status"],
          this.commandTimeoutMs
        );
        const authenticated = exitCode === 0;
        if (this.authGeneration === gen) {
          this.authCache = {
            authenticated,
            expiresAt: Date.now() + this.authCacheTtlMs,
          };
        }
        return authenticated;
      } catch {
        if (this.authGeneration === gen) {
          this.authCache = {
            authenticated: false,
            expiresAt: Date.now() + Math.min(this.authCacheTtlMs, 5_000),
          };
        }
        return false;
      } finally {
        if (this.authInFlight === task) {
          this.authInFlight = null;
        }
      }
    })();

    this.authInFlight = task;
    return task;
  }

  /**
   * Runs `agy usage --json` with a 60s in-memory cache, single-flight deduplication,
   * and graceful stale-cache fallback on timeout or transient failures.
   */
  async getUsage(): Promise<UsageResponse> {
    const now = Date.now();
    if (this.usageCache && now < this.usageCache.expiresAtMs) {
      return {
        ...this.usageCache.value,
        cached: true,
        stale: false,
      };
    }
    if (this.usageInFlight) {
      const result = await this.usageInFlight;
      return { ...result, cached: true };
    }

    const gen = this.usageGeneration;
    let task!: Promise<UsageResponse>;
    task = (async () => {
      try {
        const { exitCode, stdout } = await runCommandWithTimeout(
          [this.agyBin, "usage", "--json"],
          this.commandTimeoutMs
        );
        if (exitCode !== 0) {
          throw new Error(`agy usage exited with status ${exitCode}`);
        }
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        const fetchedAtMs = Date.now();
        const expiresAtMs = fetchedAtMs + this.usageCacheTtlMs;

        // Whitelist non-PII structured quota fields explicitly
        const responseText =
          typeof parsed.response === "string" ? redactSensitive(parsed.response) : "";
        const payload: UsageResponse = {
          cached: false,
          stale: false,
          fetchedAt: new Date(fetchedAtMs).toISOString(),
          expiresAt: new Date(expiresAtMs).toISOString(),
          data: {
            status: typeof parsed.status === "string" ? parsed.status : "UNKNOWN",
            response: responseText,
            usage:
              parsed.usage && typeof parsed.usage === "object"
                ? (parsed.usage as Record<string, unknown>)
                : {},
            command:
              parsed.command && typeof parsed.command === "object"
                ? (parsed.command as Record<string, unknown>)
                : {},
          },
        };

        if (this.usageGeneration === gen) {
          this.usageCache = { value: payload, expiresAtMs };
        }
        return payload;
      } catch (err) {
        if (this.usageCache) {
          return {
            ...this.usageCache.value,
            cached: true,
            stale: true,
            staleReason: redactSensitive(err instanceof Error ? err.message : "Refresh failed"),
          };
        }
        throw err;
      }
    })();

    this.usageInFlight = task;
    try {
      return await task;
    } finally {
      if (this.usageInFlight === task) {
        this.usageInFlight = null;
      }
    }
  }

  async listModels(): Promise<ModelOption[]> {
    const now = Date.now();
    if (this.modelsCache && now < this.modelsCache.expiresAtMs) {
      return this.modelsCache.value;
    }
    if (this.modelsInFlight) {
      return this.modelsInFlight;
    }

    const task = (async () => {
      try {
        const { exitCode, stdout } = await runCommandWithTimeout(
          [this.agyBin, "models"],
          Math.min(this.commandTimeoutMs, 15_000)
        );
        if (exitCode !== 0) {
          return this.modelsCache?.value ?? [];
        }
        const parsed = parseAgyModelsOutput(stdout);
        this.modelsCache = {
          value: parsed,
          expiresAtMs: Date.now() + 5 * 60_000,
        };
        return parsed;
      } catch {
        return this.modelsCache?.value ?? [];
      }
    })();

    this.modelsInFlight = task;
    try {
      return await task;
    } finally {
      if (this.modelsInFlight === task) {
        this.modelsInFlight = null;
      }
    }
  }
}
