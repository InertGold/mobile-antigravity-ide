import {
  DEFAULT_CODESPACE_DISPLAY_NAME,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  DEFAULT_REF,
  DEFAULT_TARGET_REPO,
  DEVICE_FLOW_SCOPE,
  GITHUB_ACCESS_TOKEN_URL,
  GITHUB_API_BASE,
  GITHUB_API_VERSION,
  GITHUB_DEVICE_CODE_URL,
  IDE_PORT,
  parseRepoSlug,
} from "./config.ts";

export interface HttpRequestOptions {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  data?: Record<string, unknown>;
  cache?: RequestCache;
}

export interface HttpResponse<T = unknown> {
  status: number;
  data: T;
  headers?: Record<string, string>;
}

export type HttpClient = (options: HttpRequestOptions) => Promise<HttpResponse>;

export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export type DevicePollResult =
  | { status: "pending"; intervalSeconds: number }
  | { status: "slow_down"; intervalSeconds: number }
  | { status: "transient_error"; intervalSeconds: number; description: string }
  | { status: "success"; accessToken: string; tokenType: string; scope: string }
  | { status: "error"; error: string; description: string };

export type DevicePollStatus =
  | { kind: "polling"; intervalSeconds: number }
  | { kind: "checking" }
  | { kind: "paused" }
  | { kind: "network_waiting"; intervalSeconds: number; message: string };

export interface DevicePollTrigger {
  checkNow: (options?: { graceDelayMs?: number; manual?: boolean }) => void;
}

export const NETWORK_WAITING_MESSAGE =
  "Waiting for network / return from browser...";

export interface GitHubUser {
  login: string;
  avatar_url: string;
  name?: string | null;
}

export interface CodespaceMachine {
  name: string;
  display_name?: string;
  cpus?: number;
  memory_in_bytes?: number;
  storage_in_bytes?: number;
  operating_system?: string;
}

export interface CodespaceSummary {
  name: string;
  display_name?: string | null;
  state: string;
  repository?: {
    full_name?: string;
    name?: string;
  };
  machine?: {
    name?: string;
    display_name?: string;
    cpus?: number;
    memory_in_bytes?: number;
  } | null;
  idle_timeout_minutes?: number | null;
  last_used_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  web_url?: string | null;
}

export type DevboxProgressPhase =
  | "creating"
  | "waking"
  | "starting_bridge"
  | "ready";

export type DevboxProgressLabel =
  | "Creating Devbox..."
  | "Waking Devbox..."
  | "Starting Bridge..."
  | "Ready";

export interface DevboxProgressUpdate {
  phase: DevboxProgressPhase;
  label: DevboxProgressLabel;
  codespace?: CodespaceSummary;
}

export class GitHubAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GitHubAuthError";
    this.code = code;
  }
}

export interface GitHubApiErrorMeta {
  endpoint?: string;
  oauthScopes?: string;
  acceptedOAuthScopes?: string;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly endpoint?: string;
  readonly oauthScopes?: string;
  readonly acceptedOAuthScopes?: string;

  constructor(status: number, message: string, meta?: GitHubApiErrorMeta) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.endpoint = meta?.endpoint;
    this.oauthScopes = meta?.oauthScopes;
    this.acceptedOAuthScopes = meta?.acceptedOAuthScopes;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

const CODESPACE_NAME_RE = /^[A-Za-z0-9-]+$/;
const TRANSITION_STATES = new Set([
  "Starting",
  "Queued",
  "Provisioning",
  "Rebuilding",
  "ShuttingDown",
  "Exporting",
  "Moving",
  "Updating",
]);
const PRIMARY_CTA_DISABLED_LABELS: Record<string, string> = {
  ShuttingDown: "Stopping Devbox...",
  Starting: "Starting Devbox...",
  Queued: "Creating Devbox...",
  Provisioning: "Provisioning Devbox...",
  Rebuilding: "Rebuilding Devbox...",
  Updating: "Updating Devbox...",
};
const CREATING_STATES = new Set(["Queued", "Provisioning", "Rebuilding"]);
const TERMINAL_ERROR_STATES = new Set(["Failed", "Archived", "Unavailable"]);

let cachedCapacitorHttp:
  | ((options: HttpRequestOptions) => Promise<HttpResponse>)
  | null = null;

async function getDefaultHttpClient(): Promise<HttpClient> {
  if (!cachedCapacitorHttp) {
    const { Capacitor, CapacitorHttp } = await import("@capacitor/core");
    cachedCapacitorHttp = async (options: HttpRequestOptions) => {
      const isNative = Capacitor.isNativePlatform();
      const headers =
        isNative && options.cache === "no-store"
          ? {
              ...options.headers,
              "Cache-Control": "no-cache",
              Pragma: "no-cache",
            }
          : options.headers;
      const response = await CapacitorHttp.request({
        url: options.url,
        method: options.method,
        headers,
        data: options.data,
        webFetchExtra: options.cache ? { cache: options.cache } : undefined,
      });
      return {
        status: response.status,
        data: response.data,
        headers: response.headers,
      };
    };
  }
  return cachedCapacitorHttp;
}

function parseJsonData<T>(raw: unknown): T {
  if (typeof raw === "string") {
    if (!raw.trim()) return {} as T;
    return JSON.parse(raw) as T;
  }
  return (raw ?? {}) as T;
}

function safeParseJsonData<T>(
  raw: unknown,
): { ok: true; data: T } | { ok: false } {
  try {
    return { ok: true, data: parseJsonData<T>(raw) };
  } catch {
    return { ok: false };
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function extractThrownErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return (err.message || err.name).trim();
  }
  if (typeof err === "string") {
    return err.trim();
  }
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    const parts = [record.message, record.error, record.code]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .map((value) => value.trim());
    return parts.join(" ");
  }
  return "";
}

const TRANSIENT_NETWORK_ERROR_RE =
  /unable to resolve host|no address associated with hostname|failed to fetch|load failed|networkerror|network request failed|network is unreachable|no internet|internet disconnected|err_internet_disconnected|err_name_not_resolved|err_network_changed|err_connection_|sockettimeout|timed out|timeout|econnreset|econnrefused|enotfound|eai_again|ehostunreach|enetunreach|connection reset|connection abort|connection refused|broken pipe|unknownhostexception|connectexception|socketexception|noroutetohostexception|sslexception|eofexception|ioexception/i;

export function isTransientNetworkError(err: unknown): boolean {
  if (isAbortError(err) || err instanceof GitHubAuthError) {
    return false;
  }
  const message = extractThrownErrorMessage(err);
  if (!message) {
    return false;
  }
  return TRANSIENT_NETWORK_ERROR_RE.test(message);
}

function extractApiErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.error_description === "string" && record.error_description.trim()) {
      return record.error_description.trim();
    }
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error.trim();
    }
  }
  return fallback;
}

function assertHttpsUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GitHubAuthError("invalid_url", "GitHub returned an invalid verification URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new GitHubAuthError("insecure_url", "Refused to open a non-HTTPS verification URL.");
  }
  return parsed.toString();
}

function createAbortError(): Error {
  const error = new Error("Operation cancelled.");
  error.name = "AbortError";
  return error;
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function apiHeaders(token: string, includeJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
  };
  if (includeJsonBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && typeof value === "string") {
      const trimmed = value.trim();
      return trimmed || undefined;
    }
  }
  return undefined;
}

async function githubApiRequest<T>(
  token: string,
  path: string,
  options: {
    method?: "GET" | "POST";
    data?: Record<string, unknown>;
    httpClient?: HttpClient;
  } = {},
): Promise<T> {
  const client = options.httpClient ?? (await getDefaultHttpClient());
  const method = options.method ?? "GET";
  const endpoint = `${method} ${path}`;
  const response = await client({
    url: `${GITHUB_API_BASE}${path}`,
    method,
    headers: apiHeaders(token, method === "POST" && options.data !== undefined),
    data: options.data,
    cache: method === "GET" ? "no-store" : undefined,
  });

  const payload = parseJsonData<T>(response.data);
  if (response.status >= 200 && response.status < 300) {
    return payload;
  }

  const fallback =
    response.status === 401
      ? "GitHub session expired. Please sign in again."
      : response.status === 403
        ? "GitHub denied access to Codespaces. Check OAuth permissions or free quota."
        : `GitHub request failed (${response.status}).`;

  const oauthScopes = getHeaderCaseInsensitive(response.headers, "X-OAuth-Scopes");
  const acceptedOAuthScopes = getHeaderCaseInsensitive(
    response.headers,
    "X-Accepted-OAuth-Scopes",
  );
  const rawMessage = extractApiErrorMessage(payload, fallback);
  const message =
    response.status === 403
      ? `403 ${endpoint}: ${rawMessage} (token scopes: ${oauthScopes || "none"}; accepted: ${acceptedOAuthScopes || "unspecified"})`
      : rawMessage;

  throw new GitHubApiError(response.status, message, {
    endpoint,
    oauthScopes,
    acceptedOAuthScopes,
  });
}

export async function requestDeviceCode(
  clientId: string,
  httpClient?: HttpClient,
): Promise<DeviceCodeResponse> {
  const trimmedClientId = clientId.trim();
  if (!trimmedClientId) {
    throw new GitHubAuthError("missing_client_id", "GitHub OAuth Client ID is required.");
  }

  const client = httpClient ?? (await getDefaultHttpClient());
  const response = await client({
    url: GITHUB_DEVICE_CODE_URL,
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    data: {
      client_id: trimmedClientId,
      scope: DEVICE_FLOW_SCOPE,
    },
  });

  const data = parseJsonData<Record<string, unknown>>(response.data);
  if (response.status < 200 || response.status >= 300) {
    throw new GitHubAuthError(
      typeof data.error === "string" ? data.error : "device_code_failed",
      extractApiErrorMessage(
        data,
        `Could not start GitHub sign-in (${response.status}).`,
      ),
    );
  }

  if (
    typeof data.device_code !== "string" ||
    typeof data.user_code !== "string" ||
    typeof data.verification_uri !== "string"
  ) {
    throw new GitHubAuthError(
      "invalid_response",
      "GitHub returned an incomplete device sign-in response.",
    );
  }

  const expiresIn =
    typeof data.expires_in === "number" && data.expires_in > 0
      ? data.expires_in
      : 900;
  const interval =
    typeof data.interval === "number" && data.interval > 0
      ? data.interval
      : 5;

  return {
    device_code: data.device_code,
    user_code: data.user_code,
    verification_uri: assertHttpsUrl(data.verification_uri),
    expires_in: expiresIn,
    interval,
  };
}

export async function pollDeviceTokenOnce(
  clientId: string,
  deviceCode: string,
  currentIntervalSeconds: number,
  httpClient?: HttpClient,
): Promise<DevicePollResult> {
  const safeInterval = currentIntervalSeconds > 0 ? currentIntervalSeconds : 5;
  const client = httpClient ?? (await getDefaultHttpClient());

  let response: HttpResponse;
  try {
    response = await client({
      url: GITHUB_ACCESS_TOKEN_URL,
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      data: {
        client_id: clientId.trim(),
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      },
    });
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    if (isTransientNetworkError(err)) {
      return {
        status: "transient_error",
        intervalSeconds: safeInterval,
        description: extractThrownErrorMessage(err) || NETWORK_WAITING_MESSAGE,
      };
    }
    throw err;
  }

  const parsed = safeParseJsonData<Record<string, unknown>>(response.data);
  if (!parsed.ok) {
    return {
      status: "transient_error",
      intervalSeconds: safeInterval,
      description: `Temporary response error from GitHub (${response.status}).`,
    };
  }
  const data = parsed.data;

  if (typeof data.access_token === "string" && data.access_token.length > 0) {
    return {
      status: "success",
      accessToken: data.access_token,
      tokenType: typeof data.token_type === "string" ? data.token_type : "bearer",
      scope: typeof data.scope === "string" ? data.scope : "",
    };
  }

  const errorCode = typeof data.error === "string" ? data.error : "";
  if (errorCode === "authorization_pending") {
    return { status: "pending", intervalSeconds: safeInterval };
  }

  if (errorCode === "slow_down") {
    const serverInterval =
      typeof data.interval === "number" && Number.isFinite(data.interval)
        ? data.interval
        : 0;
    const nextInterval =
      serverInterval > safeInterval ? serverInterval : safeInterval + 5;
    return { status: "slow_down", intervalSeconds: nextInterval };
  }

  if (errorCode === "temporarily_unavailable" || errorCode === "server_error") {
    return {
      status: "transient_error",
      intervalSeconds: safeInterval,
      description: extractApiErrorMessage(data, NETWORK_WAITING_MESSAGE),
    };
  }

  if (errorCode === "expired_token") {
    return {
      status: "error",
      error: "expired_token",
      description:
        "This sign-in code expired. Request a new code and authorize again.",
    };
  }

  if (errorCode === "access_denied") {
    return {
      status: "error",
      error: "access_denied",
      description:
        "GitHub sign-in was cancelled. Tap Sign in with GitHub to try again.",
    };
  }

  if (errorCode) {
    return {
      status: "error",
      error: errorCode,
      description: extractApiErrorMessage(
        data,
        "GitHub authorization failed. Please try again.",
      ),
    };
  }

  if (
    (response.status >= 500 && response.status < 600) ||
    response.status === 408 ||
    response.status === 429
  ) {
    return {
      status: "transient_error",
      intervalSeconds: safeInterval,
      description: extractApiErrorMessage(
        data,
        `GitHub is temporarily unreachable (${response.status}).`,
      ),
    };
  }

  return {
    status: "error",
    error: response.status >= 400 ? `http_${response.status}` : "unknown_error",
    description: extractApiErrorMessage(
      data,
      `Unexpected response from GitHub (${response.status}).`,
    ),
  };
}

export interface PollForAccessTokenOptions {
  clientId: string;
  deviceCode: string;
  intervalSeconds: number;
  expiresInSeconds?: number;
  signal?: AbortSignal;
  httpClient?: HttpClient;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  isPaused?: () => boolean;
  onIntervalChange?: (nextIntervalSeconds: number) => void;
  onStatusChange?: (status: DevicePollStatus) => void;
  onReady?: (trigger: DevicePollTrigger) => void;
}

export async function pollForAccessToken(
  options: PollForAccessTokenOptions,
): Promise<{ accessToken: string; tokenType: string; scope: string }> {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const expiresInMs = (options.expiresInSeconds ?? 900) * 1000;
  const deadline = now() + expiresInMs;
  let intervalSeconds = options.intervalSeconds > 0 ? options.intervalSeconds : 5;

  let inFlight = false;
  let activeSleepController: AbortController | null = null;
  let inGraceSleep = false;
  let pendingImmediate = false;
  let pendingGraceDelayMs = 0;
  let pendingManual = false;
  let resumeAfterInFlight = false;
  let resumeGraceDelayMs = 0;
  let lastStatusKey = "";

  const emitStatus = (status: DevicePollStatus) => {
    const key =
      status.kind === "polling"
        ? `polling:${status.intervalSeconds}`
        : status.kind === "network_waiting"
          ? `network_waiting:${status.intervalSeconds}:${status.message}`
          : status.kind;
    if (key === lastStatusKey) return;
    lastStatusKey = key;
    options.onStatusChange?.(status);
  };

  const sleepWithWake = async (
    ms: number,
    isGrace: boolean,
  ): Promise<"completed" | "woken"> => {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    const controller = new AbortController();
    activeSleepController = controller;
    inGraceSleep = isGrace;
    const onParentAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onParentAbort, { once: true });
    try {
      await sleep(ms, controller.signal);
      return options.signal?.aborted ? "woken" : "completed";
    } catch (err) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      if (isAbortError(err) && controller.signal.aborted) {
        return "woken";
      }
      throw err;
    } finally {
      options.signal?.removeEventListener("abort", onParentAbort);
      if (activeSleepController === controller) {
        activeSleepController = null;
        inGraceSleep = false;
      }
    }
  };

  const trigger: DevicePollTrigger = {
    checkNow: ({ graceDelayMs = 0, manual = false } = {}) => {
      if (options.signal?.aborted) return;
      const safeGraceMs = Math.max(0, graceDelayMs);
      if (inFlight) {
        if (!manual) {
          resumeAfterInFlight = true;
          resumeGraceDelayMs = safeGraceMs;
        }
        return;
      }
      if (inGraceSleep && !manual) {
        return;
      }
      pendingImmediate = true;
      if (manual) {
        pendingManual = true;
        pendingGraceDelayMs = 0;
      } else if (!pendingManual) {
        pendingGraceDelayMs = safeGraceMs;
      }
      activeSleepController?.abort();
    },
  };

  options.onReady?.(trigger);

  while (now() < deadline) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    if (!pendingImmediate) {
      const remainingMs = Math.max(0, deadline - now());
      if (remainingMs <= 0) break;
      const outcome = await sleepWithWake(
        Math.min(intervalSeconds * 1000, remainingMs),
        false,
      );
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      if (outcome === "completed" && !pendingImmediate && now() >= deadline) {
        break;
      }
    }

    if (pendingImmediate) {
      const graceMs = pendingGraceDelayMs;
      const isManual = pendingManual;
      pendingImmediate = false;
      pendingGraceDelayMs = 0;

      if (graceMs > 0) {
        const remainingMs = Math.max(0, deadline - now());
        if (remainingMs <= 0) break;
        await sleepWithWake(Math.min(graceMs, remainingMs), true);
        if (options.signal?.aborted) {
          throw createAbortError();
        }
        if (pendingImmediate && pendingManual) {
          pendingImmediate = false;
          pendingGraceDelayMs = 0;
        }
      }

      if (now() >= deadline) break;

      if (!isManual && !pendingManual && options.isPaused?.()) {
        emitStatus({ kind: "paused" });
        continue;
      }
      pendingManual = false;
    } else if (options.isPaused?.()) {
      emitStatus({ kind: "paused" });
      continue;
    }

    if (now() >= deadline) break;

    inFlight = true;
    resumeAfterInFlight = false;
    emitStatus({ kind: "checking" });
    let result: DevicePollResult;
    try {
      result = await pollDeviceTokenOnce(
        options.clientId,
        options.deviceCode,
        intervalSeconds,
        options.httpClient,
      );
    } finally {
      inFlight = false;
    }

    if (options.signal?.aborted) {
      throw createAbortError();
    }

    if (result.status === "success") {
      return {
        accessToken: result.accessToken,
        tokenType: result.tokenType,
        scope: result.scope,
      };
    }

    if (result.status === "pending") {
      resumeAfterInFlight = false;
      emitStatus({ kind: "polling", intervalSeconds });
      continue;
    }

    if (result.status === "slow_down") {
      resumeAfterInFlight = false;
      intervalSeconds = result.intervalSeconds;
      options.onIntervalChange?.(intervalSeconds);
      emitStatus({ kind: "polling", intervalSeconds });
      continue;
    }

    if (result.status === "transient_error") {
      emitStatus({
        kind: "network_waiting",
        intervalSeconds,
        message: NETWORK_WAITING_MESSAGE,
      });
      if (resumeAfterInFlight && !options.isPaused?.()) {
        pendingImmediate = true;
        pendingGraceDelayMs = resumeGraceDelayMs;
        resumeAfterInFlight = false;
      }
      continue;
    }

    throw new GitHubAuthError(result.error, result.description);
  }

  throw new GitHubAuthError(
    "expired_token",
    "This sign-in code expired. Request a new code and authorize again.",
  );
}

export function fetchGitHubUser(
  token: string,
  httpClient?: HttpClient,
): Promise<GitHubUser> {
  return githubApiRequest<GitHubUser>(token, "/user", { httpClient });
}

export async function listCodespaces(
  token: string,
  httpClient?: HttpClient,
): Promise<CodespaceSummary[]> {
  const data = await githubApiRequest<{ codespaces?: CodespaceSummary[] }>(
    token,
    "/user/codespaces",
    { httpClient },
  );
  return Array.isArray(data.codespaces) ? data.codespaces : [];
}

function statePriority(state: string): number {
  if (state === "Available") return 0;
  if (state === "Starting") return 1;
  if (CREATING_STATES.has(state)) return 2;
  if (state === "Shutdown" || state === "Stopped") return 3;
  if (TERMINAL_ERROR_STATES.has(state)) return 5;
  return 4;
}

export function findTargetCodespace(
  codespaces: CodespaceSummary[],
  targetRepoFullName = DEFAULT_TARGET_REPO,
): CodespaceSummary | null {
  const parsedTarget = parseRepoSlug(targetRepoFullName);
  const targetFullLower = (parsedTarget?.fullName ?? DEFAULT_TARGET_REPO).toLowerCase();
  const targetRepoLower = (parsedTarget?.repo ?? "mobile-antigravity-ide").toLowerCase();

  const matches = codespaces
    .map((cs) => {
      const fullLower = cs.repository?.full_name?.toLowerCase() ?? "";
      const repoLower =
        cs.repository?.name?.toLowerCase() ??
        (fullLower.includes("/") ? fullLower.split("/")[1] : "");

      let repoRank: number | null = null;
      if (fullLower === targetFullLower) {
        repoRank = 0;
      } else if (repoLower === targetRepoLower || repoLower === "mobile-antigravity-ide") {
        repoRank = 1;
      }

      return repoRank === null ? null : { cs, repoRank };
    })
    .filter((entry): entry is { cs: CodespaceSummary; repoRank: number } => entry !== null);

  if (matches.length === 0) return null;

  matches.sort((a, b) => {
    if (a.repoRank !== b.repoRank) return a.repoRank - b.repoRank;
    const stateDiff = statePriority(a.cs.state) - statePriority(b.cs.state);
    if (stateDiff !== 0) return stateDiff;
    const aTime = Date.parse(a.cs.last_used_at ?? a.cs.updated_at ?? a.cs.created_at ?? "") || 0;
    const bTime = Date.parse(b.cs.last_used_at ?? b.cs.updated_at ?? b.cs.created_at ?? "") || 0;
    return bTime - aTime;
  });

  return matches[0].cs;
}

export function selectLowestCost2CoreMachine(machines: CodespaceMachine[]): string {
  const valid = machines.filter(
    (machine) => typeof machine.name === "string" && machine.name.trim().length > 0,
  );
  if (valid.length === 0) {
    return "basicLinux32gb";
  }

  const preferred = valid.find(
    (machine) => machine.name.toLowerCase() === "basiclinux32gb",
  );
  if (preferred) {
    return preferred.name;
  }

  const sortByCost = (list: CodespaceMachine[]) =>
    [...list].sort((a, b) => {
      const cpuA = a.cpus ?? Number.MAX_SAFE_INTEGER;
      const cpuB = b.cpus ?? Number.MAX_SAFE_INTEGER;
      if (cpuA !== cpuB) return cpuA - cpuB;
      const memA = a.memory_in_bytes ?? Number.MAX_SAFE_INTEGER;
      const memB = b.memory_in_bytes ?? Number.MAX_SAFE_INTEGER;
      if (memA !== memB) return memA - memB;
      const diskA = a.storage_in_bytes ?? Number.MAX_SAFE_INTEGER;
      const diskB = b.storage_in_bytes ?? Number.MAX_SAFE_INTEGER;
      return diskA - diskB;
    });

  const twoCore = valid.filter((machine) => machine.cpus === 2);
  if (twoCore.length > 0) {
    return sortByCost(twoCore)[0].name;
  }

  const twoOrMoreCores = valid.filter((machine) => (machine.cpus ?? 0) >= 2);
  if (twoOrMoreCores.length > 0) {
    return sortByCost(twoOrMoreCores)[0].name;
  }

  return sortByCost(valid)[0].name;
}

export async function getRepositoryId(
  token: string,
  owner: string,
  repo: string,
  httpClient?: HttpClient,
): Promise<number> {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const data = await githubApiRequest<{ id?: unknown }>(token, path, {
    httpClient,
  });
  if (
    typeof data.id !== "number" ||
    !Number.isSafeInteger(data.id) ||
    data.id <= 0
  ) {
    throw new GitHubApiError(
      502,
      `GitHub did not return a valid repository id for ${owner}/${repo}.`,
      { endpoint: `GET ${path}` },
    );
  }
  return data.id;
}

export async function listCodespaceMachines(
  token: string,
  owner: string,
  repo: string,
  httpClient?: HttpClient,
): Promise<CodespaceMachine[]> {
  const data = await githubApiRequest<{ machines?: CodespaceMachine[] }>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/codespaces/machines`,
    { httpClient },
  );
  return Array.isArray(data.machines) ? data.machines : [];
}

export async function createCodespace(
  token: string,
  owner: string,
  repo: string,
  httpClient?: HttpClient,
): Promise<CodespaceSummary> {
  const repositoryId = await getRepositoryId(token, owner, repo, httpClient);
  let machine = "basicLinux32gb";
  try {
    const machines = await listCodespaceMachines(token, owner, repo, httpClient);
    machine = selectLowestCost2CoreMachine(machines);
  } catch (err) {
    if (
      !(err instanceof GitHubApiError) ||
      (err.status !== 403 && err.status !== 404)
    ) {
      throw err;
    }
  }

  return githubApiRequest<CodespaceSummary>(token, "/user/codespaces", {
    method: "POST",
    data: {
      repository_id: repositoryId,
      ref: DEFAULT_REF,
      machine,
      display_name: DEFAULT_CODESPACE_DISPLAY_NAME,
      idle_timeout_minutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
    },
    httpClient,
  });
}

export function getCodespace(
  token: string,
  name: string,
  httpClient?: HttpClient,
): Promise<CodespaceSummary> {
  assertValidCodespaceName(name);
  return githubApiRequest<CodespaceSummary>(
    token,
    `/user/codespaces/${encodeURIComponent(name)}`,
    { httpClient },
  );
}

export function startCodespace(
  token: string,
  name: string,
  httpClient?: HttpClient,
): Promise<CodespaceSummary> {
  assertValidCodespaceName(name);
  return githubApiRequest<CodespaceSummary>(
    token,
    `/user/codespaces/${encodeURIComponent(name)}/start`,
    { method: "POST", httpClient },
  );
}

export function stopCodespace(
  token: string,
  name: string,
  httpClient?: HttpClient,
): Promise<CodespaceSummary> {
  assertValidCodespaceName(name);
  return githubApiRequest<CodespaceSummary>(
    token,
    `/user/codespaces/${encodeURIComponent(name)}/stop`,
    { method: "POST", httpClient },
  );
}

function assertValidCodespaceName(codespaceName: string): string {
  const trimmed = codespaceName.trim();
  if (!trimmed || !CODESPACE_NAME_RE.test(trimmed)) {
    throw new Error("Invalid Codespace name.");
  }
  return trimmed;
}

export function buildCodespaceIdeUrl(
  codespaceName: string,
  port: number = IDE_PORT,
): string {
  const safeName = assertValidCodespaceName(codespaceName);
  const safePort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : IDE_PORT;
  return `https://${safeName}-${safePort}.app.github.dev`;
}

export const FOREGROUND_STATUS_POLL_INTERVAL_MS = 30_000;

export function isCodespaceRunning(state: string): boolean {
  return state === "Available";
}

export function isCodespaceTransitioning(state: string): boolean {
  return TRANSITION_STATES.has(state);
}

/**
 * True when the 30s foreground status poll should run.
 * Excludes ShuttingDown, which uses the dedicated 3s waitForCodespaceShutdown loop.
 */
export function shouldForegroundPollCodespace(
  state: string | null | undefined,
): boolean {
  if (!state) return false;
  return (
    isCodespaceRunning(state) ||
    (isCodespaceTransitioning(state) && state !== "ShuttingDown")
  );
}

export type StopCodespaceOutcome =
  | { status: "stopped"; codespace: CodespaceSummary }
  | { status: "already_stopped"; codespace: CodespaceSummary }
  | { status: "stopping"; codespace: CodespaceSummary }
  | { status: "not_found"; codespace: null }
  | {
      status: "failed";
      codespace: CodespaceSummary;
      message: string;
      errorStatus: number;
    };

const STOP_CONFLICT_STATUSES = new Set([400, 404, 409, 422]);

export async function stopCodespaceOrRefresh(
  token: string,
  name: string,
  httpClient?: HttpClient,
): Promise<StopCodespaceOutcome> {
  assertValidCodespaceName(name);
  try {
    const updated = await stopCodespace(token, name, httpClient);
    if (updated.state === "Shutdown" || updated.state === "Stopped") {
      return { status: "stopped", codespace: updated };
    }
    return { status: "stopping", codespace: updated };
  } catch (err) {
    if (err instanceof GitHubApiError && err.isUnauthorized) {
      throw err;
    }
    if (
      !(err instanceof GitHubApiError) ||
      !STOP_CONFLICT_STATUSES.has(err.status)
    ) {
      throw err;
    }
    if (err.status === 404) {
      return { status: "not_found", codespace: null };
    }

    let latest: CodespaceSummary;
    try {
      latest = await getCodespace(token, name, httpClient);
    } catch (refreshErr) {
      if (refreshErr instanceof GitHubApiError && refreshErr.isUnauthorized) {
        throw refreshErr;
      }
      if (refreshErr instanceof GitHubApiError && refreshErr.status === 404) {
        return { status: "not_found", codespace: null };
      }
      throw err;
    }

    if (latest.state === "Shutdown" || latest.state === "Stopped") {
      return { status: "already_stopped", codespace: latest };
    }
    if (latest.state === "ShuttingDown") {
      return { status: "stopping", codespace: latest };
    }
    return {
      status: "failed",
      codespace: latest,
      message: err.message,
      errorStatus: err.status,
    };
  }
}

export function isPrimaryCtaDisabledForState(
  state: string | null | undefined,
): boolean {
  if (!state) return false;
  return Object.prototype.hasOwnProperty.call(PRIMARY_CTA_DISABLED_LABELS, state);
}

export function getTransitionalCtaLabel(
  state: string | null | undefined,
): string | null {
  if (!state) return null;
  return Object.prototype.hasOwnProperty.call(PRIMARY_CTA_DISABLED_LABELS, state)
    ? PRIMARY_CTA_DISABLED_LABELS[state]
    : null;
}

export type ShutdownPollStatus =
  | "shutdown"
  | "state_changed"
  | "not_found"
  | "timeout";

export interface ShutdownPollResult {
  status: ShutdownPollStatus;
  codespace: CodespaceSummary | null;
}

export interface ShutdownPollTrigger {
  checkNow: () => void;
}

export interface WaitForCodespaceShutdownOptions {
  token: string;
  codespaceName: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: HttpClient;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  isPaused?: () => boolean;
  onUpdate?: (codespace: CodespaceSummary) => void;
  onReady?: (trigger: ShutdownPollTrigger) => void;
}

export async function waitForCodespaceShutdown(
  options: WaitForCodespaceShutdownOptions,
): Promise<ShutdownPollResult> {
  const pollIntervalMs = options.pollIntervalMs ?? 3000;
  const timeoutMs = options.timeoutMs ?? 90_000;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const deadline = now() + timeoutMs;

  let lastCodespace: CodespaceSummary | null = null;
  let activeSleepController: AbortController | null = null;
  let wakeRequested = false;

  const sleepWithWake = async (ms: number): Promise<void> => {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    const controller = new AbortController();
    activeSleepController = controller;
    const onParentAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onParentAbort, { once: true });
    try {
      await sleep(ms, controller.signal);
    } catch (err) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }
      if (isAbortError(err) && controller.signal.aborted) {
        return;
      }
      throw err;
    } finally {
      options.signal?.removeEventListener("abort", onParentAbort);
      if (activeSleepController === controller) {
        activeSleepController = null;
      }
    }
  };

  options.onReady?.({
    checkNow: () => {
      if (options.signal?.aborted) return;
      wakeRequested = true;
      activeSleepController?.abort();
    },
  });

  while (now() < deadline) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    if (!wakeRequested) {
      const remainingMs = Math.max(0, deadline - now());
      if (remainingMs <= 0) break;
      await sleepWithWake(Math.min(pollIntervalMs, remainingMs));
      if (options.signal?.aborted) {
        throw createAbortError();
      }
    }

    const wasWakeRequested = wakeRequested;
    wakeRequested = false;

    if (!wasWakeRequested && now() >= deadline) {
      break;
    }

    if (options.isPaused?.()) {
      continue;
    }

    let cs: CodespaceSummary;
    try {
      cs = await getCodespace(
        options.token,
        options.codespaceName,
        options.httpClient,
      );
    } catch (err) {
      if (options.signal?.aborted || isAbortError(err)) {
        throw createAbortError();
      }
      if (err instanceof GitHubApiError && err.status === 404) {
        return { status: "not_found", codespace: null };
      }
      if (err instanceof GitHubApiError && err.isUnauthorized) {
        throw err;
      }
      if (isTransientNetworkError(err)) {
        continue;
      }
      throw err;
    }

    if (options.signal?.aborted) {
      throw createAbortError();
    }

    lastCodespace = cs;
    options.onUpdate?.(cs);

    if (cs.state === "Shutdown" || cs.state === "Stopped") {
      return { status: "shutdown", codespace: cs };
    }

    if (cs.state !== "ShuttingDown") {
      return { status: "state_changed", codespace: cs };
    }
  }

  return { status: "timeout", codespace: lastCodespace };
}

export function mapCodespaceProgress(
  state: string,
  isCreating = false,
): { phase: DevboxProgressPhase; label: DevboxProgressLabel } {
  if (state === "Available") {
    return { phase: "ready", label: "Ready" };
  }
  if (CREATING_STATES.has(state) || (isCreating && state !== "Starting")) {
    return { phase: "creating", label: "Creating Devbox..." };
  }
  return { phase: "waking", label: "Waking Devbox..." };
}

export interface WaitForCodespaceReadyOptions {
  token: string;
  codespaceName: string;
  isCreating?: boolean;
  pollIntervalMs?: number;
  bridgeGraceMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: HttpClient;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  onProgress?: (update: DevboxProgressUpdate) => void;
}

export async function waitForCodespaceReady(
  options: WaitForCodespaceReadyOptions,
): Promise<CodespaceSummary> {
  const pollIntervalMs = options.pollIntervalMs ?? 3000;
  const bridgeGraceMs = options.bridgeGraceMs ?? 1200;
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const deadline = now() + timeoutMs;

  while (now() < deadline) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const cs = await getCodespace(
      options.token,
      options.codespaceName,
      options.httpClient,
    );

    if (cs.state === "Available") {
      if (bridgeGraceMs > 0) {
        options.onProgress?.({
          phase: "starting_bridge",
          label: "Starting Bridge...",
          codespace: cs,
        });
        await sleep(bridgeGraceMs, options.signal);
      }
      options.onProgress?.({
        phase: "ready",
        label: "Ready",
        codespace: cs,
      });
      return cs;
    }

    if (TERMINAL_ERROR_STATES.has(cs.state)) {
      throw new GitHubApiError(
        500,
        `Devbox entered "${cs.state}" state. Try restarting or recreating it in GitHub Codespaces.`,
      );
    }

    const progress = mapCodespaceProgress(cs.state, Boolean(options.isCreating));
    options.onProgress?.({ ...progress, codespace: cs });

    await sleep(pollIntervalMs, options.signal);
  }

  throw new GitHubApiError(
    504,
    "Devbox took longer than expected to wake. Check its status and try again.",
  );
}
