import { redactSensitive } from "../config.ts";
import type { UsageResponse } from "../types.ts";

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

  private usageCache: UsageCacheEntry | null = null;
  private usageInFlight: Promise<UsageResponse> | null = null;

  constructor(options: AgyCliServiceOptions) {
    this.agyBin = options.agyBin;
    this.authCacheTtlMs = options.authCacheTtlMs;
    this.usageCacheTtlMs = options.usageCacheTtlMs;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 25_000;
  }

  /**
   * Returns boolean only. Discards CLI stdout/stderr so the signed-in email is never exposed.
   */
  async isAuthenticated(): Promise<boolean> {
    const now = Date.now();
    if (this.authCache && now < this.authCache.expiresAt) {
      return this.authCache.authenticated;
    }
    if (this.authInFlight) {
      return this.authInFlight;
    }

    this.authInFlight = (async () => {
      try {
        const { exitCode } = await runCommandWithTimeout(
          [this.agyBin, "login", "--status"],
          this.commandTimeoutMs
        );
        const authenticated = exitCode === 0;
        this.authCache = {
          authenticated,
          expiresAt: Date.now() + this.authCacheTtlMs,
        };
        return authenticated;
      } catch {
        this.authCache = {
          authenticated: false,
          expiresAt: Date.now() + Math.min(this.authCacheTtlMs, 5_000),
        };
        return false;
      } finally {
        this.authInFlight = null;
      }
    })();

    return this.authInFlight;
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

    this.usageInFlight = (async () => {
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

        this.usageCache = { value: payload, expiresAtMs };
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

    try {
      return await this.usageInFlight;
    } finally {
      this.usageInFlight = null;
    }
  }
}
