import { isAbsolute, relative, resolve } from "node:path";
import type { PermissionRequestPayload } from "../types.ts";

export interface AutoApprovalDecision {
  safe: boolean;
  reason: string;
}

const HARD_DENY_RE =
  /(?:^|[\s;|&])(?:sudo|su|doas|chmod|chown|chgrp|rm|rmdir|shred|dd|mkfs|fdisk|mount|umount|systemctl|service|crontab|kill|pkill|killall|reboot|shutdown|poweroff|halt|curl|wget|ssh|scp|rsync|sftp|nc|netcat|socat|telnet|ftp|nmap|gh|docker|podman|kubectl|terraform|aws|gcloud|az|eval|exec|env|printenv|export|source|unset|alias)\b/i;

const INLINE_EXEC_RE =
  /(?:^|[\s;|&])(?:(?:bun|node|deno|perl|ruby)\s+(?:-e|--eval|-p|--print|eval)\b|(?:python|python3)\s+-c\b|(?:sh|bash|zsh|dash|fish)\s+-c\b)/i;

const DANGEROUS_SHELL_SYNTAX_RE = /\$\(|`|<\(|>\(/;
const PATH_TRAVERSAL_RE = /(?:^|[\s"'=/])\.\.(?:$|[\s"'/])/;

const SAFE_SCRIPT_NAME_RE =
  /^(?:dev|start|build|test|lint|typecheck|check|preview|format|fmt|serve|compile|storybook)(?::[a-zA-Z0-9._-]+)?$/;

const SAFE_READ_BINS = new Set([
  "ls",
  "ll",
  "pwd",
  "echo",
  "printf",
  "cat",
  "head",
  "tail",
  "wc",
  "stat",
  "file",
  "which",
  "whereis",
  "uname",
  "whoami",
  "date",
  "tree",
  "grep",
  "rg",
  "fd",
  "ack",
  "jq",
  "diff",
  "cmp",
  "sort",
  "uniq",
  "cut",
  "tr",
  "basename",
  "dirname",
  "realpath",
  "nl",
  "true",
  "false",
  "test",
  "[",
  "mkdir",
  "touch",
]);

const SAFE_RUNNER_TOOLS = new Set([
  "tsc",
  "vite",
  "eslint",
  "prettier",
  "vitest",
  "jest",
  "biome",
  "oxlint",
  "astro",
  "next",
  "playwright",
]);

const SAFE_DIRECT_DEV_BINS = new Set([
  "tsc",
  "eslint",
  "prettier",
  "vitest",
  "jest",
  "vite",
  "biome",
  "oxlint",
  "pytest",
  "ruff",
  "mypy",
]);

function isPathInsideWorkspace(rawPath: string, projectPath: string): boolean {
  const cleaned = rawPath.replace(/^["']|["']$/g, "").trim();
  if (!cleaned || cleaned === "/dev/null") return true;
  if (cleaned.startsWith("~")) return false;
  if (!isAbsolute(cleaned)) {
    const resolved = resolve(projectPath, cleaned);
    const rel = relative(projectPath, resolved);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  }
  const resolved = resolve(cleaned);
  const rel = relative(resolve(projectPath), resolved);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function tokenizeSimple(segment: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(segment)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}

function hasOutsideWorkspacePath(tokens: string[], projectPath: string): boolean {
  for (const tok of tokens) {
    if (!tok || tok === "/dev/null") continue;
    // Skip URLs or flags without '='
    if (/^https?:\/\//i.test(tok)) continue;
    if (tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      if (eqIdx === -1) continue;
      const rhs = tok.slice(eqIdx + 1);
      if ((rhs.startsWith("/") || rhs.startsWith("~") || rhs.includes("..")) && !isPathInsideWorkspace(rhs, projectPath)) {
        return true;
      }
      continue;
    }
    if (tok.startsWith("/") || tok.startsWith("~") || tok === ".." || tok.startsWith("../") || tok.includes("/../")) {
      if (!isPathInsideWorkspace(tok, projectPath)) {
        return true;
      }
    }
  }
  return false;
}

function hasUnsafeRedirection(segment: string, projectPath: string): boolean {
  const re = /(?:\d*>>?|<)\s*("[^"]*"|'[^']*'|[^\s;|&]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(segment)) !== null) {
    const target = (match[1] ?? "").trim();
    if (!target || target.startsWith("&")) continue; // e.g. 2>&1
    if (!isPathInsideWorkspace(target, projectPath)) {
      return true;
    }
  }
  return false;
}

function isSafeSegment(segment: string, projectPath: string): AutoApprovalDecision {
  const trimmed = segment.trim();
  if (!trimmed) return { safe: true, reason: "empty" };

  if (DANGEROUS_SHELL_SYNTAX_RE.test(trimmed)) {
    return { safe: false, reason: "Contains command/process substitution." };
  }
  if (HARD_DENY_RE.test(trimmed)) {
    return { safe: false, reason: "Matches restricted or destructive command." };
  }
  if (INLINE_EXEC_RE.test(trimmed)) {
    return { safe: false, reason: "Inline script execution requires review." };
  }
  if (PATH_TRAVERSAL_RE.test(trimmed)) {
    return { safe: false, reason: "Parent directory traversal requires review." };
  }
  if (hasUnsafeRedirection(trimmed, projectPath)) {
    return { safe: false, reason: "Redirection targets outside workspace." };
  }

  const tokens = tokenizeSimple(trimmed);
  if (tokens.length === 0) return { safe: true, reason: "empty" };

  if (hasOutsideWorkspacePath(tokens, projectPath)) {
    return { safe: false, reason: "References a path outside the project folder." };
  }

  const bin = tokens[0]!.toLowerCase();
  const arg1 = (tokens[1] ?? "").toLowerCase();
  const arg2 = tokens[2] ?? "";

  if (bin === "cd") {
    const dest = tokens[1] ?? "";
    if (!dest || !isPathInsideWorkspace(dest, projectPath)) {
      return { safe: false, reason: "cd outside workspace requires review." };
    }
    return { safe: true, reason: "Workspace cd" };
  }

  if (bin === "find") {
    if (tokens.some((t) => /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls)$/i.test(t))) {
      return { safe: false, reason: "find with mutating/exec flag requires review." };
    }
    return { safe: true, reason: "Read-only find" };
  }

  if (bin === "sed") {
    if (tokens.some((t) => /^(-i|--in-place)/.test(t))) {
      return { safe: false, reason: "In-place sed requires review." };
    }
    if (tokens.includes("-n")) {
      return { safe: true, reason: "Read-only sed" };
    }
    return { safe: false, reason: "Non-readonly sed requires review." };
  }

  if (SAFE_READ_BINS.has(bin)) {
    return { safe: true, reason: `Safe workspace command (${bin})` };
  }

  if (bin === "git") {
    if (["status", "diff", "log", "show", "rev-parse", "ls-files", "describe", "shortlog", "blame"].includes(arg1)) {
      return { safe: true, reason: `Read-only git ${arg1}` };
    }
    if (arg1 === "branch") {
      if (tokens.some((t) => /^(-d|-D|-m|-M|-c|-C|--delete|--move|--copy)$/.test(t))) {
        return { safe: false, reason: "Mutating git branch requires review." };
      }
      return { safe: true, reason: "Read-only git branch" };
    }
    if (arg1 === "tag") {
      if (tokens.some((t) => /^(-d|--delete|-f|--force|-a|-s)$/.test(t))) {
        return { safe: false, reason: "Mutating git tag requires review." };
      }
      return { safe: true, reason: "Read-only git tag" };
    }
    if (arg1 === "remote") {
      if (!arg2 || arg2 === "-v" || arg2 === "show" || arg2 === "get-url") {
        return { safe: true, reason: "Read-only git remote" };
      }
    }
    return { safe: false, reason: `git ${arg1 || "command"} requires review.` };
  }

  if (bin === "bun") {
    if (arg1 === "test" || arg1 === "--version" || arg1 === "-v" || arg1 === "check") {
      return { safe: true, reason: `Bun ${arg1}` };
    }
    if (arg1 === "run" && SAFE_SCRIPT_NAME_RE.test(arg2)) {
      return { safe: true, reason: `Bun script ${arg2}` };
    }
    if (arg1 === "x" && SAFE_RUNNER_TOOLS.has(arg2.toLowerCase())) {
      return { safe: true, reason: `Bun tool ${arg2}` };
    }
    return { safe: false, reason: `bun ${arg1 || "command"} requires review.` };
  }

  if (bin === "bunx" || bin === "npx") {
    if (SAFE_RUNNER_TOOLS.has(arg1)) {
      return { safe: true, reason: `${bin} ${arg1}` };
    }
    return { safe: false, reason: `${bin} ${arg1 || "tool"} requires review.` };
  }

  if (bin === "npm" || bin === "pnpm" || bin === "yarn") {
    if (["test", "build", "lint", "typecheck", "check", "dev", "start", "preview", "ls", "list", "--version", "-v"].includes(arg1)) {
      return { safe: true, reason: `${bin} ${arg1}` };
    }
    if (arg1 === "run" && SAFE_SCRIPT_NAME_RE.test(arg2)) {
      return { safe: true, reason: `${bin} run ${arg2}` };
    }
    return { safe: false, reason: `${bin} ${arg1 || "command"} requires review.` };
  }

  if (SAFE_DIRECT_DEV_BINS.has(bin)) {
    return { safe: true, reason: `Dev tool ${bin}` };
  }

  if ((bin === "python3" || bin === "python") && arg1 === "-m" && arg2 === "http.server") {
    return { safe: true, reason: "Static HTTP dev server" };
  }

  if (bin === "go" && ["test", "vet", "build", "version"].includes(arg1)) {
    return { safe: true, reason: `go ${arg1}` };
  }

  if (bin === "cargo" && ["check", "test", "build", "--version"].includes(arg1)) {
    return { safe: true, reason: `cargo ${arg1}` };
  }

  return { safe: false, reason: `Command '${bin}' is not on the Auto allowlist.` };
}

/**
 * Splits a shell command line into independent segments on &&, ||, ;, |, and newlines
 * outside single/double quotes.
 */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    const next = command[i + 1] ?? "";
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        current += command[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      segments.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "\n") {
      segments.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current);
  return segments;
}

/**
 * Conservative safety classifier used under `Auto` mode when `agy` emits a
 * `session/request_permission` prompt (e.g. inside Linux Codespaces containers
 * without OS user-namespace sandboxing).
 */
export function classifyAutoApproval(
  payload: Pick<PermissionRequestPayload, "command" | "title" | "toolCall">,
  projectPath: string
): AutoApprovalDecision {
  const toolRec =
    payload.toolCall && typeof payload.toolCall === "object"
      ? (payload.toolCall as Record<string, unknown>)
      : null;
  const kind = typeof toolRec?.kind === "string" ? toolRec.kind.toLowerCase() : "";
  const rawInput =
    toolRec?.rawInput && typeof toolRec.rawInput === "object"
      ? (toolRec.rawInput as Record<string, unknown>)
      : null;

  // Non-shell file read/edit/search tools inside workspace
  if (!payload.command && (kind === "read" || kind === "edit" || kind === "search" || kind === "write")) {
    const pathCandidate =
      (typeof rawInput?.Path === "string" && rawInput.Path) ||
      (typeof rawInput?.TargetFile === "string" && rawInput.TargetFile) ||
      (typeof rawInput?.path === "string" && rawInput.path) ||
      (typeof rawInput?.file_path === "string" && rawInput.file_path) ||
      "";
    if (!pathCandidate || isPathInsideWorkspace(pathCandidate, projectPath)) {
      return { safe: true, reason: `Workspace ${kind}` };
    }
    return { safe: false, reason: "File path is outside the project folder." };
  }

  const command = typeof payload.command === "string" ? payload.command.trim() : "";
  if (!command) {
    return { safe: false, reason: "Unknown tool action requires review." };
  }

  const segments = splitShellSegments(command);
  if (segments.length === 0) {
    return { safe: false, reason: "Empty command requires review." };
  }

  const reasons: string[] = [];
  for (const seg of segments) {
    const decision = isSafeSegment(seg, projectPath);
    if (!decision.safe) return decision;
    if (decision.reason && decision.reason !== "empty") {
      reasons.push(decision.reason);
    }
  }

  return {
    safe: true,
    reason: reasons[0] ?? "Safe workspace command",
  };
}
