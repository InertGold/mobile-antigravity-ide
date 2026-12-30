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
  | { status: "success"; accessToken: string; tokenType: string; scope: string }
  | { status: "error"; error: string; description: string };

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

export class GitHubApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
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
const CREATING_STATES = new Set(["Queued", "Provisioning", "Rebuilding"]);
const TERMINAL_ERROR_STATES = new Set(["Failed", "Archived", "Unavailable"]);

let cachedCapacitorHttp:
  | ((options: HttpRequestOptions) => Promise<HttpResponse>)
  | null = null;

async function getDefaultHttpClient(): Promise<HttpClient> {
  if (!cachedCapacitorHttp) {
    const { CapacitorHttp } = await import("@capacitor/core");
    cachedCapacitorHttp = async (options: HttpRequestOptions) => {
      const response = await CapacitorHttp.request({
        url: options.url,
        method: options.method,
        headers: options.headers,
        data: options.data,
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
  const response = await client({
    url: `${GITHUB_API_BASE}${path}`,
    method,
    headers: apiHeaders(token, method === "POST" && options.data !== undefined),
    data: options.data,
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

  throw new GitHubApiError(
    response.status,
    extractApiErrorMessage(payload, fallback),
  );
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

  const response = await client({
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

  const data = parseJsonData<Record<string, unknown>>(response.data);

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
  onIntervalChange?: (nextIntervalSeconds: number) => void;
}

export async function pollForAccessToken(
  options: PollForAccessTokenOptions,
): Promise<{ accessToken: string; tokenType: string; scope: string }> {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const expiresInMs = (options.expiresInSeconds ?? 900) * 1000;
  const deadline = now() + expiresInMs;
  let intervalSeconds = options.intervalSeconds > 0 ? options.intervalSeconds : 5;

  while (now() < deadline) {
    await sleep(intervalSeconds * 1000, options.signal);
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    const result = await pollDeviceTokenOnce(
      options.clientId,
      options.deviceCode,
      intervalSeconds,
      options.httpClient,
    );

    if (result.status === "success") {
      return {
        accessToken: result.accessToken,
        tokenType: result.tokenType,
        scope: result.scope,
      };
    }

    if (result.status === "pending") {
      continue;
    }

    if (result.status === "slow_down") {
      intervalSeconds = result.intervalSeconds;
      options.onIntervalChange?.(intervalSeconds);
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
  const machines = await listCodespaceMachines(token, owner, repo, httpClient);
  const machine = selectLowestCost2CoreMachine(machines);

  return githubApiRequest<CodespaceSummary>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/codespaces`,
    {
      method: "POST",
      data: {
        ref: DEFAULT_REF,
        machine,
        display_name: DEFAULT_CODESPACE_DISPLAY_NAME,
        idle_timeout_minutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
      },
      httpClient,
    },
  );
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

export function isCodespaceRunning(state: string): boolean {
  return state === "Available";
}

export function isCodespaceTransitioning(state: string): boolean {
  return TRANSITION_STATES.has(state);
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
