export const DEFAULT_GITHUB_CLIENT_ID = "Ov23lihHfcMKO3NsEk3k";
export const DEFAULT_TARGET_REPO = "InertGold/mobile-antigravity-ide";
export const DEFAULT_REF = "main";
export const DEFAULT_CODESPACE_DISPLAY_NAME = "zero-gravity-ide";
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 60;
export const IDE_PORT = 8787;
export const DEVICE_FLOW_SCOPE = "codespace read:user";

export const GITHUB_API_BASE = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
export const GITHUB_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";

export const LAUNCHER_BG_COLOR = "#090d16";
export const LAUNCHER_VERSION = "1.2.2.1";

export const REPO_LINKS = {
  github: "https://github.com/InertGold/mobile-antigravity-ide",
  releases: "https://github.com/InertGold/mobile-antigravity-ide/releases",
  issues: "https://github.com/InertGold/mobile-antigravity-ide/issues",
} as const;

export const PREF_KEYS = {
  githubToken: "zero_gravity.github_token",
  customClientId: "zero_gravity.custom_client_id",
  customRepo: "zero_gravity.custom_repo",
} as const;

export interface ParsedRepo {
  owner: string;
  repo: string;
  fullName: string;
}

export interface LauncherConfig {
  clientId: string;
  owner: string;
  repo: string;
  fullName: string;
  isCustomClientId: boolean;
  isCustomRepo: boolean;
}

const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const CLIENT_ID_RE = /^[A-Za-z0-9_.-]{6,80}$/;

function readEnvClientId(): string | undefined {
  const meta = import.meta as ImportMeta & {
    env?: Record<string, string | undefined>;
  };
  const value = meta.env?.VITE_GITHUB_CLIENT_ID?.trim();
  return value && CLIENT_ID_RE.test(value) ? value : undefined;
}

export function getDefaultClientId(): string {
  return readEnvClientId() ?? DEFAULT_GITHUB_CLIENT_ID;
}

export function isValidClientId(value: string): boolean {
  return CLIENT_ID_RE.test(value.trim());
}

export function parseRepoSlug(value: string): ParsedRepo | null {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  const parts = trimmed.split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!owner || !repo) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) return null;
  return { owner, repo, fullName: `${owner}/${repo}` };
}

export function resolveLauncherConfig(overrides?: {
  clientId?: string | null;
  repo?: string | null;
}): LauncherConfig {
  const envOrDefaultClientId = getDefaultClientId();
  const rawClientId = overrides?.clientId?.trim() ?? "";
  const hasCustomClientId = rawClientId.length > 0 && isValidClientId(rawClientId);
  const clientId = hasCustomClientId ? rawClientId : envOrDefaultClientId;

  const fallbackRepo = parseRepoSlug(DEFAULT_TARGET_REPO)!;
  const rawRepo = overrides?.repo?.trim() ?? "";
  const parsedCustomRepo = rawRepo.length > 0 ? parseRepoSlug(rawRepo) : null;
  const resolvedRepo = parsedCustomRepo ?? fallbackRepo;

  return {
    clientId,
    owner: resolvedRepo.owner,
    repo: resolvedRepo.repo,
    fullName: resolvedRepo.fullName,
    isCustomClientId: hasCustomClientId && rawClientId !== envOrDefaultClientId,
    isCustomRepo:
      parsedCustomRepo !== null &&
      parsedCustomRepo.fullName.toLowerCase() !== DEFAULT_TARGET_REPO.toLowerCase(),
  };
}
