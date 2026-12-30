import { isAbsolute, relative, resolve } from "node:path";
import type { PermissionRequestPayload } from "../types.ts";

export interface AutoApprovalDecision {
  safe: boolean;
  reason: string;
}

const HARD_DENY_RE =
  /(?:^|[\s;|&])(?:sudo|su|doas|chmod|chown|chgrp|rm|rmdir|shred|dd|mkfs|fdisk|mount|umount|systemctl|service|crontab|kill|pkill|killall|reboot|shutdown|poweroff|halt|wget|ssh|scp|rsync|sftp|nc|netcat|socat|telnet|ftp|nmap|gh|docker|podman|kubectl|terraform|aws|gcloud|az|eval|exec|env|printenv|export|source|unset|alias)\b/i;

const INLINE_EXEC_RE =
  /(?:^|[\s;|&])(?:(?:bun|node|deno|perl|ruby)\s+(?:-e|--eval|-p|--print|eval)\b|(?:python|python3)\s+-c\b|(?:sh|bash|zsh|dash|fish)\s+-c\b)/i;

const DANGEROUS_SHELL_SYNTAX_RE = /\$\(|`|<\(|>\(/;
const PATH_TRAVERSAL_RE = /(?:^|[\s"'=/])\.\.(?:$|[\s"'/])/;
const LOCALHOST_URL_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i;
const FOR_LOOP_RE = /^for\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+in\s+([^;]+?)\s*;\s*do\s+([\s\S]+?)\s*;\s*done$/;
const SAFE_LOOP_ITEM_RE = /^[a-zA-Z0-9._:/-]+$/;

const SAFE_SCRIPT_NAME_RE =
  /^(?:dev|start|build|test|lint|typecheck|check|preview|format|fmt|serve|compile|storybook)(?::[a-zA-Z0-9._-]+)?$/;

const PURE_READ_ONLY_BINS = new Set([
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
]);

const SAFE_READ_BINS = new Set([...PURE_READ_ONLY_BINS, "mkdir", "touch"]);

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

function hasUnsafeRedirection(segment: string): boolean {
  // Strip quoted strings so regexes/echo literals like `class="foo"` or `"a > b"` aren't misread.
  const unquoted = segment.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "");
  const re = /(?:\d*>>?|<)\s*([^\s;|&]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(unquoted)) !== null) {
    const target = (match[1] ?? "").trim();
    if (!target || target.startsWith("&") || target === "/dev/null") continue; // allow 2>&1 and >/dev/null
    return true;
  }
  return false;
}

function isSafeLocalhostCurl(tokens: string[]): AutoApprovalDecision {
  const mutatingFlags = new Set([
    "-d",
    "--data",
    "--data-raw",
    "--data-binary",
    "--data-urlencode",
    "--data-ascii",
    "--json",
    "-F",
    "--form",
    "--form-string",
    "-T",
    "--upload-file",
    "-o",
    "--output",
    "-O",
    "--remote-name",
    "-K",
    "--config",
    "-u",
    "--user",
    "-D",
    "--dump-header",
    "-c",
    "--cookie-jar",
  ]);
  const valueFlags = new Set([
    "--max-time",
    "-m",
    "--connect-timeout",
    "-H",
    "--header",
    "-A",
    "--user-agent",
    "-w",
    "--write-out",
    "-X",
    "--request",
  ]);

  let sawUrl = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (mutatingFlags.has(tok) || [...mutatingFlags].some((f) => tok.startsWith(`${f}=`))) {
      return { safe: false, reason: `curl flag '${tok}' requires review.` };
    }
    if (tok === "-X" || tok === "--request") {
      const method = (tokens[i + 1] ?? "").toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        return { safe: false, reason: `curl HTTP method '${method || "?"}' requires review.` };
      }
      i += 1;
      continue;
    }
    if (tok.startsWith("-X") && tok.length > 2) {
      const method = tok.slice(2).toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        return { safe: false, reason: `curl HTTP method '${method}' requires review.` };
      }
      continue;
    }
    if (tok.startsWith("--request=")) {
      const method = tok.slice("--request=".length).toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        return { safe: false, reason: `curl HTTP method '${method}' requires review.` };
      }
      continue;
    }
    if (valueFlags.has(tok)) {
      i += 1;
      continue;
    }
    if (tok === ">/dev/null" || tok === "2>/dev/null" || tok === "2>&1" || tok === "1>&2") {
      continue;
    }
    if (tok === ">" || tok === "2>") {
      const nextTok = tokens[i + 1] ?? "";
      if (nextTok === "/dev/null") {
        i += 1;
        continue;
      }
      return { safe: false, reason: "curl redirection requires review." };
    }
    if (tok.startsWith("-")) continue;

    if (!LOCALHOST_URL_RE.test(tok)) {
      return { safe: false, reason: "curl is only auto-approved for localhost/127.0.0.1 URLs." };
    }
    sawUrl = true;
  }

  return sawUrl
    ? { safe: true, reason: "Safe localhost curl check" }
    : { safe: false, reason: "curl without an explicit localhost URL requires review." };
}

function isSafeReadOnlySubCommand(cmd: string, projectPath: string): AutoApprovalDecision {
  const trimmed = cmd.trim();
  if (!trimmed) return { safe: false, reason: "Empty substitution requires review." };
  if (DANGEROUS_SHELL_SYNTAX_RE.test(trimmed)) {
    return { safe: false, reason: "Nested command substitution requires review." };
  }
  if (HARD_DENY_RE.test(trimmed) || INLINE_EXEC_RE.test(trimmed) || PATH_TRAVERSAL_RE.test(trimmed)) {
    return { safe: false, reason: "Restricted command inside substitution requires review." };
  }
  if (hasUnsafeRedirection(trimmed)) {
    return { safe: false, reason: "Redirection inside inspection command requires review." };
  }

  const segments = splitShellSegments(trimmed);
  for (const seg of segments) {
    const tokens = tokenizeSimple(seg.trim());
    if (tokens.length === 0) continue;
    if (hasOutsideWorkspacePath(tokens, projectPath)) {
      return { safe: false, reason: "References a path outside the project folder." };
    }
    const bin = tokens[0]!.toLowerCase();
    if (bin === "find") {
      if (tokens.some((t) => /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls)$/i.test(t))) {
        return { safe: false, reason: "find with mutating/exec flag requires review." };
      }
      continue;
    }
    if (bin === "sed") {
      if (tokens.some((t) => /^(-i|--in-place)/.test(t)) || !tokens.includes("-n")) {
        return { safe: false, reason: "Non-readonly sed requires review." };
      }
      continue;
    }
    if (!PURE_READ_ONLY_BINS.has(bin)) {
      return { safe: false, reason: `Command '${bin}' is not read-only.` };
    }
  }
  return { safe: true, reason: "Read-only workspace inspection" };
}

function extractSimpleSubstitutions(body: string): { sanitized: string; inners: string[] } | null {
  const inners: string[] = [];
  let sanitized = "";
  let i = 0;
  while (i < body.length) {
    if (body[i] === "$" && body[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      while (j < body.length && depth > 0) {
        if (body[j] === "$" && body[j + 1] === "(") {
          return null; // Reject nested $(...)
        }
        if (body[j] === "(") depth += 1;
        else if (body[j] === ")") depth -= 1;
        j += 1;
      }
      if (depth !== 0) return null;
      inners.push(body.slice(i + 2, j - 1));
      sanitized += "__SUB__";
      i = j;
      continue;
    }
    sanitized += body[i]!;
    i += 1;
  }
  return { sanitized, inners };
}

function isSafeReadOnlyLoop(command: string, projectPath: string): AutoApprovalDecision | null {
  const match = FOR_LOOP_RE.exec(command.trim());
  if (!match) return null;
  const itemsRaw = (match[2] ?? "").trim();
  const bodyRaw = (match[3] ?? "").trim();

  if (bodyRaw.includes("`") || bodyRaw.includes("<(") || bodyRaw.includes(">(")) {
    return { safe: false, reason: "Unsafe shell syntax inside loop requires review." };
  }

  const items = itemsRaw.split(/\s+/).filter(Boolean);
  if (items.length === 0 || items.some((it) => !SAFE_LOOP_ITEM_RE.test(it) || it.includes(".."))) {
    return { safe: false, reason: "Dynamic loop items require review." };
  }

  const extracted = extractSimpleSubstitutions(bodyRaw);
  if (!extracted) {
    return { safe: false, reason: "Nested or unclosed substitution in loop requires review." };
  }

  for (const inner of extracted.inners) {
    const innerDecision = isSafeReadOnlySubCommand(inner, projectPath);
    if (!innerDecision.safe) return innerDecision;
  }

  const bodyDecision = isSafeReadOnlySubCommand(extracted.sanitized, projectPath);
  if (!bodyDecision.safe) return bodyDecision;
  return { safe: true, reason: "Read-only workspace inspection loop" };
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
  if (hasUnsafeRedirection(trimmed)) {
    return { safe: false, reason: "File redirection requires review." };
  }

  const tokens = tokenizeSimple(trimmed);
  if (tokens.length === 0) return { safe: true, reason: "empty" };

  if (hasOutsideWorkspacePath(tokens, projectPath)) {
    return { safe: false, reason: "References a path outside the project folder." };
  }

  const bin = tokens[0]!.toLowerCase();
  const arg1 = (tokens[1] ?? "").toLowerCase();
  const arg2 = tokens[2] ?? "";

  if (bin === "curl") {
    return isSafeLocalhostCurl(tokens);
  }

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

  // Handle single safe read-only workspace inspection loops (e.g. `for cls in ...; do printf ... "$(grep -c ...)"; done`).
  const loopDecision = isSafeReadOnlyLoop(command, projectPath);
  if (loopDecision !== null) {
    return loopDecision;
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
