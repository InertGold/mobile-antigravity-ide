import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { redactSensitive } from "../config.ts";
import type {
  AuthFlowState,
  AuthPendingLoginInfo,
  AuthStatusResponse,
  AuthSubmitResponse,
} from "../types.ts";

const DEFAULT_LOGIN_TTL_MS = 5 * 60_000;
const DEFAULT_URL_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_SUBMIT_TIMEOUT_MS = 35_000;
const DEFAULT_CANCEL_GRACE_MS = 2_000;
const MAX_BUFFER_CHARS = 32_768;

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const OAUTH_URL_RE = /https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[^\s"'<>]+/i;
const VERIFICATION_URL_RE = /https:\/\/accounts\.google\.com\/v3\/signin\/continue\?[^\s"'<>]+/i;
const VERIFICATION_TEXT_RE = /account verification is required/i;
const OAUTH_CALLBACK_RE = /https?:\/\/[^\s"'<>]*oauth-callback\?[^\s"'<>]+/gi;
const CODE_PARAM_RE = /([?&](?:code|state)=)[^&\s"'<>]+/gi;

export class AuthFlowError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "AuthFlowError";
    this.code = code;
    this.status = status;
  }
}

export interface AuthCacheController {
  isAuthenticated: (options?: { force?: boolean }) => Promise<boolean>;
  invalidateAuthCache: () => void;
  invalidateUsageCache: () => void;
}

export interface AgyAuthFlowManagerOptions {
  agyBin: string;
  authCache: AuthCacheController;
  loginTtlMs?: number;
  urlWaitTimeoutMs?: number;
  submitTimeoutMs?: number;
  cancelGraceMs?: number;
  env?: Record<string, string | undefined>;
}

interface PendingLoginSession {
  loginId: string;
  authUrl: string;
  state: AuthFlowState;
  createdAt: string;
  expiresAtMs: number;
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  pid: number;
  stdoutBuf: string;
  stderrBuf: string;
  exitCode: number | null;
  exited: boolean;
  exitPromise: Promise<number>;
  streamsDone: Promise<void>;
  ttlTimer: Timer | null;
  cancelled: boolean;
  onUrlChunk: (() => void) | null;
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function trimTrailingUrlPunctuation(url: string): string {
  return url.replace(/[.,;:)>\]]+$/, "");
}

function appendCapped(current: string, chunk: string): string {
  const combined = current + chunk;
  if (combined.length <= MAX_BUFFER_CHARS) return combined;
  return combined.slice(combined.length - MAX_BUFFER_CHARS);
}

/**
 * Pure helper: extract Google OAuth authorization URL from CLI output.
 * Returns null if the URL has not arrived yet.
 */
export function extractOAuthUrl(rawOutput: string): string | null {
  const cleaned = stripAnsi(rawOutput);
  const match = OAUTH_URL_RE.exec(cleaned);
  if (!match?.[0]) return null;
  return trimTrailingUrlPunctuation(match[0]);
}

/**
 * Pure helper: detect Gate 1 account verification requirement and extract the
 * exact `https://accounts.google.com/v3/signin/continue?...` URL if present.
 */
export function extractVerificationDetails(
  rawOutput: string
): { required: boolean; verificationUrl: string | null } {
  const cleaned = stripAnsi(rawOutput);
  const urlMatch = VERIFICATION_URL_RE.exec(cleaned);
  const verificationUrl = urlMatch?.[0] ? trimTrailingUrlPunctuation(urlMatch[0]) : null;
  const required = Boolean(verificationUrl) || VERIFICATION_TEXT_RE.test(cleaned);
  return { required, verificationUrl };
}

/**
 * Sanitizes CLI error/verification text before returning it to the client.
 * Strips ANSI codes, emails, bearer tokens, callback URLs, query secrets,
 * and any echoed authorization code (never logs or leaks the pasted code).
 */
export function sanitizeAuthMessage(rawText: string, submittedCode?: string): string {
  let out = stripAnsi(rawText);

  if (submittedCode) {
    const trimmed = submittedCode.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join("[redacted-code]");
    }
    try {
      const maybeUrl = new URL(trimmed);
      const urlCode = maybeUrl.searchParams.get("code");
      if (urlCode && urlCode.length >= 4) {
        out = out.split(urlCode).join("[redacted-code]");
      }
      const urlState = maybeUrl.searchParams.get("state");
      if (urlState && urlState.length >= 4) {
        out = out.split(urlState).join("[redacted-state]");
      }
    } catch {
      // Plain authorization code, not a full callback URL
    }
  }

  out = out.replace(OAUTH_CALLBACK_RE, "[redacted-callback-url]");
  out = out.replace(CODE_PARAM_RE, "$1[redacted]");
  out = redactSensitive(out);
  return out.replace(/\s+/g, " ").trim();
}

async function isProcessGroupAlive(pgid: number): Promise<boolean> {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }

  // Ignore zombies (`State: Z`/`X`) reparented to PID 1 inside minimal containers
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

function sendGroupSignal(
  pgid: number,
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
  signal: NodeJS.Signals
): void {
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

async function waitForGroupGone(
  pgid: number,
  exitPromise: Promise<number>,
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
    await new Promise((r) => setTimeout(r, 60));
  }
  return leaderExited && !(await isProcessGroupAlive(pgid));
}

async function reapProcessGroup(
  pgid: number,
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
  exitPromise: Promise<number>,
  graceMs: number
): Promise<void> {
  try {
    proc.stdin.end();
  } catch {
    // ignore closed stdin
  }

  sendGroupSignal(pgid, proc, "SIGTERM");
  const goneGracefully = await waitForGroupGone(pgid, exitPromise, graceMs);
  if (!goneGracefully) {
    sendGroupSignal(pgid, proc, "SIGKILL");
    await waitForGroupGone(pgid, exitPromise, 1000);
  }
}

async function pumpStream(
  stream: ReadableStream<Uint8Array>,
  onText: (chunk: string) => void
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (text) onText(text);
    }
    const tail = decoder.decode();
    if (tail) onText(tail);
  } catch {
    // Stream closed during teardown/cancel
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function summarizeErrorOutput(rawOutput: string, exitCode: number | null, submittedCode?: string): string {
  const cleaned = sanitizeAuthMessage(rawOutput, submittedCode);
  const errorLineMatch = /(?:error|failed|invalid|denied|expired|cancelled)[^.\n]*/i.exec(cleaned);
  if (errorLineMatch?.[0]) {
    const snippet = errorLineMatch[0].trim();
    return snippet.length > 260 ? `${snippet.slice(0, 257)}...` : snippet;
  }
  if (exitCode !== null) {
    return `Google sign-in failed (exit code ${exitCode}). Please try again.`;
  }
  return "Google sign-in failed. Please try again.";
}

export class AgyAuthFlowManager {
  private readonly agyBin: string;
  private readonly authCache: AuthCacheController;
  private readonly loginTtlMs: number;
  private readonly urlWaitTimeoutMs: number;
  private readonly submitTimeoutMs: number;
  private readonly cancelGraceMs: number;
  private readonly env?: Record<string, string | undefined>;

  private pending: PendingLoginSession | null = null;
  private startLock: Promise<void> = Promise.resolve();

  constructor(options: AgyAuthFlowManagerOptions) {
    this.agyBin = options.agyBin;
    this.authCache = options.authCache;
    this.loginTtlMs = options.loginTtlMs ?? DEFAULT_LOGIN_TTL_MS;
    this.urlWaitTimeoutMs = options.urlWaitTimeoutMs ?? DEFAULT_URL_WAIT_TIMEOUT_MS;
    this.submitTimeoutMs = options.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS;
    this.cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    this.env = options.env;
  }

  private toPublicPending(session: PendingLoginSession): AuthPendingLoginInfo {
    return {
      loginId: session.loginId,
      authUrl: session.authUrl,
      state: session.state,
      createdAt: session.createdAt,
    };
  }

  private clearTtlTimer(session: PendingLoginSession): void {
    if (session.ttlTimer) {
      clearTimeout(session.ttlTimer);
      session.ttlTimer = null;
    }
  }

  private async expireIfStale(): Promise<void> {
    const current = this.pending;
    if (!current) return;
    if (Date.now() >= current.expiresAtMs || current.exited) {
      await this.cancelSession(current);
    }
  }

  private async cancelSession(session: PendingLoginSession): Promise<void> {
    if (session.cancelled) return;
    session.cancelled = true;
    session.onUrlChunk = null;
    this.clearTtlTimer(session);
    if (this.pending === session) {
      this.pending = null;
    }
    await reapProcessGroup(session.pid, session.proc, session.exitPromise, this.cancelGraceMs);
  }

  async getStatus(): Promise<AuthStatusResponse> {
    await this.expireIfStale();
    const authenticated = await this.authCache.isAuthenticated();
    const current = this.pending;
    return {
      authenticated,
      pendingLogin: current && current.authUrl ? this.toPublicPending(current) : null,
    };
  }

  /**
   * Single-flight start: cancels any previous pending login, spawns
   * `agy login --no-browser` in a detached process group with a 5-minute TTL,
   * waits for the Google OAuth URL, and returns `{ loginId, authUrl }`.
   */
  async startLogin(): Promise<{ loginId: string; authUrl: string }> {
    let releaseLock!: () => void;
    const prevLock = this.startLock;
    this.startLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    await prevLock;

    try {
      // Cancel any existing or stale pending login before spawning a new one
      if (this.pending) {
        await this.cancelSession(this.pending);
      }

      const proc = Bun.spawn([this.agyBin, "login", "--no-browser"], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        detached: true,
        env: this.env ? { ...process.env, ...this.env } : process.env,
      });

      const nowMs = Date.now();
      const loginId = `login_${randomUUID().slice(0, 12)}`;
      const session: PendingLoginSession = {
        loginId,
        authUrl: "",
        state: "starting",
        createdAt: new Date(nowMs).toISOString(),
        expiresAtMs: nowMs + this.loginTtlMs,
        proc,
        pid: proc.pid,
        stdoutBuf: "",
        stderrBuf: "",
        exitCode: null,
        exited: false,
        exitPromise: proc.exited.then((code) => {
          session.exited = true;
          session.exitCode = code;
          session.onUrlChunk?.();
          return code;
        }),
        streamsDone: Promise.resolve(),
        ttlTimer: null,
        cancelled: false,
        onUrlChunk: null,
      };

      const stdoutTask = pumpStream(proc.stdout, (chunk) => {
        session.stdoutBuf = appendCapped(session.stdoutBuf, chunk);
        session.onUrlChunk?.();
      });
      const stderrTask = pumpStream(proc.stderr, (chunk) => {
        session.stderrBuf = appendCapped(session.stderrBuf, chunk);
        session.onUrlChunk?.();
      });
      session.streamsDone = Promise.all([stdoutTask, stderrTask]).then(() => undefined);

      session.ttlTimer = setTimeout(() => {
        if (this.pending === session) {
          void this.cancelSession(session);
        }
      }, this.loginTtlMs);

      this.pending = session;

      const authUrl = await this.waitForOAuthUrl(session);
      if (session.cancelled || this.pending !== session) {
        throw new AuthFlowError(
          "LOGIN_CANCELLED",
          "Sign-in was cancelled before the Google URL was ready.",
          409
        );
      }

      session.authUrl = authUrl;
      session.state = "awaiting_code";
      return { loginId: session.loginId, authUrl: session.authUrl };
    } finally {
      releaseLock();
    }
  }

  private async waitForOAuthUrl(session: PendingLoginSession): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let settleUrlTimer: Timer | null = null;
      let waitTimer: Timer | null = null;

      const cleanup = () => {
        session.onUrlChunk = null;
        if (settleUrlTimer) clearTimeout(settleUrlTimer);
        if (waitTimer) clearTimeout(waitTimer);
      };

      const finishResolve = (url: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(url);
      };

      const finishReject = (err: AuthFlowError) => {
        if (settled) return;
        settled = true;
        cleanup();
        void this.cancelSession(session);
        reject(err);
      };

      const inspect = () => {
        if (settled) return;
        if (session.cancelled) {
          finishReject(new AuthFlowError("LOGIN_CANCELLED", "Sign-in was cancelled.", 409));
          return;
        }

        // Inspect stdout and stderr separately so a synthetic separator newline
        // never looks like whitespace terminating a split URL chunk.
        const inspectBuf = (buf: string): { url: string; terminated: boolean } | null => {
          const clean = stripAnsi(buf);
          const match = OAUTH_URL_RE.exec(clean);
          if (!match?.[0]) return null;
          const url = trimTrailingUrlPunctuation(match[0]);
          const nextChar = clean[match.index + url.length];
          return {
            url,
            terminated: Boolean(nextChar && /\s/.test(nextChar)),
          };
        };

        const found = inspectBuf(session.stdoutBuf) ?? inspectBuf(session.stderrBuf);
        if (found) {
          if (found.terminated || session.exited) {
            finishResolve(found.url);
            return;
          }
          if (settleUrlTimer) clearTimeout(settleUrlTimer);
          settleUrlTimer = setTimeout(() => {
            const latest = inspectBuf(session.stdoutBuf) ?? inspectBuf(session.stderrBuf);
            if (latest) finishResolve(latest.url);
          }, 250);
          return;
        }

        if (session.exited) {
          void session.streamsDone.finally(() => {
            const lateCombined = `${session.stdoutBuf}\n${session.stderrBuf}`;
            const lateUrl = extractOAuthUrl(lateCombined);
            if (lateUrl) {
              finishResolve(lateUrl);
              return;
            }
            const verif = extractVerificationDetails(lateCombined);
            if (verif.required) {
              finishReject(
                new AuthFlowError(
                  "VERIFICATION_REQUIRED",
                  "Account verification is required before signing in.",
                  409
                )
              );
              return;
            }
            const msg = summarizeErrorOutput(lateCombined, session.exitCode);
            finishReject(new AuthFlowError("LOGIN_START_FAILED", msg, 502));
          });
        }
      };

      session.onUrlChunk = inspect;
      waitTimer = setTimeout(() => {
        finishReject(
          new AuthFlowError(
            "LOGIN_URL_TIMEOUT",
            "Timed out waiting for Google sign-in URL from agy login.",
            504
          )
        );
      }, this.urlWaitTimeoutMs);

      inspect();
    });
  }

  /**
   * Submits an authorization code (or full callback URL) to the pending login's stdin.
   * NEVER logs the code or callback URL.
   */
  async submitCode(loginId: string, code: string): Promise<AuthSubmitResponse> {
    await this.expireIfStale();
    const session = this.pending;
    if (!session || session.loginId !== loginId) {
      throw new AuthFlowError(
        "LOGIN_NOT_FOUND",
        "No active sign-in session matches that ID. Start a new sign-in.",
        409
      );
    }
    if (session.state === "submitting") {
      throw new AuthFlowError(
        "LOGIN_BUSY",
        "Authorization code is already being verified.",
        409
      );
    }

    const trimmedCode = code.trim();
    if (!trimmedCode) {
      throw new AuthFlowError("INVALID_CODE", "Authorization code is required.", 400);
    }

    session.state = "submitting";
    this.clearTtlTimer(session);

    // Clear buffers captured during the URL prompt stage before checking submission result
    const priorStdoutLen = session.stdoutBuf.length;
    const priorStderrLen = session.stderrBuf.length;

    try {
      session.proc.stdin.write(`${trimmedCode}\n`);
      await session.proc.stdin.flush();
      session.proc.stdin.end();
    } catch {
      // Process may have exited early; fall through to read exit code & stderr
    }

    let submitTimer: Timer | undefined;
    let timedOut = false;
    try {
      await Promise.race([
        session.exitPromise,
        new Promise<void>((resolve) => {
          submitTimer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, this.submitTimeoutMs);
        }),
      ]);
    } finally {
      if (submitTimer) clearTimeout(submitTimer);
    }

    if (timedOut) {
      await this.cancelSession(session);
      return {
        status: "error",
        message: "Timed out waiting for Google sign-in confirmation. Please retry.",
      };
    }

    // Ensure both stdout/stderr readers finish draining (short bounded wait)
    await Promise.race([
      session.streamsDone,
      new Promise<void>((r) => setTimeout(r, 1_500)),
    ]);

    const wasCancelled = session.cancelled;
    const exitCode = session.exitCode;
    const postOut = session.stdoutBuf.slice(Math.min(priorStdoutLen, session.stdoutBuf.length));
    const postErr = session.stderrBuf.slice(Math.min(priorStderrLen, session.stderrBuf.length));
    const combinedPost = `${postOut}\n${postErr}`;
    const combinedAll = `${session.stdoutBuf}\n${session.stderrBuf}`;

    if (this.pending === session) {
      this.pending = null;
    }
    session.cancelled = true;
    session.onUrlChunk = null;

    if (wasCancelled) {
      return {
        status: "error",
        message: "Sign-in was cancelled. Please start again.",
      };
    }

    // Gate 1 verification check (prioritize post-submit output, fall back to full output)
    const verifPost = extractVerificationDetails(combinedPost);
    const verifAll = verifPost.required ? verifPost : extractVerificationDetails(combinedAll);

    if (exitCode === 0 && !verifPost.required) {
      this.authCache.invalidateAuthCache();
      const verified = await this.authCache.isAuthenticated({ force: true });
      if (verified) {
        this.authCache.invalidateUsageCache();
        return { status: "authenticated" };
      }
      if (verifAll.required) {
        return {
          status: "verification_required",
          verificationUrl: verifAll.verificationUrl,
          message:
            "Account verification is required by Google before Antigravity can sign in.",
        };
      }
      return {
        status: "error",
        message:
          "Sign-in exited cleanly, but authentication status could not be verified. Please try again.",
      };
    }

    if (verifAll.required) {
      const cleaned = sanitizeAuthMessage(combinedPost || combinedAll, trimmedCode);
      const conciseMessage =
        cleaned && cleaned.length <= 280 && !/https:\/\/accounts\.google\.com/i.test(cleaned)
          ? cleaned
          : "Account verification is required by Google before Antigravity can complete sign-in.";
      return {
        status: "verification_required",
        verificationUrl: verifAll.verificationUrl,
        message: conciseMessage,
      };
    }

    return {
      status: "error",
      message: summarizeErrorOutput(combinedPost || combinedAll, exitCode, trimmedCode),
    };
  }

  async cancelLogin(loginId?: string): Promise<{ ok: true; cancelled: boolean }> {
    const current = this.pending;
    if (!current) return { ok: true, cancelled: false };
    if (loginId && current.loginId !== loginId) {
      return { ok: true, cancelled: false };
    }
    await this.cancelSession(current);
    return { ok: true, cancelled: true };
  }

  async shutdown(): Promise<void> {
    if (this.pending) {
      await this.cancelSession(this.pending);
    }
  }
}
