import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  PathJailError,
  resolveNoFollowInProjectJail,
  resolveProjectDir,
} from "../fs/jail.ts";
import {
  ALLOWED_ENV_FILES,
  McpConfigSchema,
  SkillNameSchema,
  type AllowedEnvFile,
  type EnvConfigResponse,
  type EnvEntry,
  type McpConfig,
  type RuleFileRecord,
  type SkillFileRecord,
} from "../types.ts";

const ALLOWED_ENV_SET = new Set<string>(ALLOWED_ENV_FILES);
const MAX_ENV_BYTES = 256 * 1024;
const MAX_RULE_BYTES = 256 * 1024;
const MAX_SKILL_BYTES = 256 * 1024;
const RULE_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.md$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class ConfigManagerError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "ConfigManagerError";
    this.code = code;
    this.status = status;
  }
}

type ParsedEnvLine =
  | { kind: "blank"; raw: string }
  | { kind: "comment"; raw: string }
  | { kind: "entry"; key: string; value: string; comment?: string; hasExport: boolean };

function unquoteEnvValue(raw: string): { value: string; comment?: string } {
  const trimmed = raw.trimStart();
  if (!trimmed) return { value: "" };

  if (trimmed.startsWith('"')) {
    let out = "";
    let i = 1;
    let closed = false;
    while (i < trimmed.length) {
      const ch = trimmed[i]!;
      if (ch === "\\" && i + 1 < trimmed.length) {
        const next = trimmed[i + 1]!;
        if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else if (next === "t") out += "\t";
        else out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        closed = true;
        i += 1;
        break;
      }
      out += ch;
      i += 1;
    }
    if (closed) {
      const rest = trimmed.slice(i).trim();
      const comment = rest.startsWith("#") ? rest.slice(1).trim() : undefined;
      return { value: out, ...(comment ? { comment } : {}) };
    }
    return { value: trimmed.slice(1) };
  }

  if (trimmed.startsWith("'")) {
    const closeIdx = trimmed.indexOf("'", 1);
    if (closeIdx !== -1) {
      const value = trimmed.slice(1, closeIdx);
      const rest = trimmed.slice(closeIdx + 1).trim();
      const comment = rest.startsWith("#") ? rest.slice(1).trim() : undefined;
      return { value, ...(comment ? { comment } : {}) };
    }
    return { value: trimmed.slice(1) };
  }

  // Unquoted: strip trailing inline comment preceded by whitespace
  const hashMatch = /\s+#(.*)$/.exec(trimmed);
  if (hashMatch && hashMatch.index !== undefined) {
    const value = trimmed.slice(0, hashMatch.index).trimEnd();
    const comment = hashMatch[1]?.trim();
    return { value, ...(comment ? { comment } : {}) };
  }

  return { value: trimmed.trimEnd() };
}

function parseEnvLines(content: string): ParsedEnvLine[] {
  const lines = content.split(/\r?\n/);
  const result: ParsedEnvLine[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed === "") {
      result.push({ kind: "blank", raw });
      continue;
    }
    if (trimmed.startsWith("#")) {
      result.push({ kind: "comment", raw });
      continue;
    }

    const match = /^(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(trimmed);
    if (!match) {
      // Preserve unrecognized lines as comment lines rather than dropping data
      result.push({ kind: "comment", raw });
      continue;
    }

    const hasExport = Boolean(match[1]);
    const key = match[2]!;
    const rawVal = match[3] ?? "";
    const { value, comment } = unquoteEnvValue(rawVal);
    result.push({ kind: "entry", key, value, ...(comment ? { comment } : {}), hasExport });
  }

  // Drop single trailing blank line produced by trailing newline
  if (result.length > 0 && result[result.length - 1]?.kind === "blank") {
    result.pop();
  }

  return result;
}

function formatEnvValue(value: string): string {
  if (value === "") return "";
  const needsQuotes = /[\s#"'`\\$\r\n]/.test(value);
  if (!needsQuotes) return value;
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function serializeEnvPreservingComments(existingContent: string, nextEntries: EnvEntry[]): string {
  const existingLines = existingContent ? parseEnvLines(existingContent) : [];
  const remaining = new Map<string, EnvEntry>();
  for (const entry of nextEntries) {
    if (!ENV_KEY_RE.test(entry.key)) {
      throw new ConfigManagerError("INVALID_ENV_KEY", `Invalid env key '${entry.key}'.`, 400);
    }
    remaining.set(entry.key, entry);
  }

  const out: string[] = [];
  for (const line of existingLines) {
    if (line.kind === "blank") {
      out.push("");
      continue;
    }
    if (line.kind === "comment") {
      out.push(line.raw);
      continue;
    }
    const updated = remaining.get(line.key);
    if (!updated) {
      // Entry deleted by user
      continue;
    }
    remaining.delete(line.key);
    const prefix = line.hasExport ? "export " : "";
    const valStr = formatEnvValue(updated.value);
    const comment = updated.comment?.trim();
    const commentSuffix = comment ? ` # ${comment}` : "";
    out.push(`${prefix}${updated.key}=${valStr}${commentSuffix}`);
  }

  // Append newly added entries
  for (const entry of remaining.values()) {
    const valStr = formatEnvValue(entry.value);
    const comment = entry.comment?.trim();
    const commentSuffix = comment ? ` # ${comment}` : "";
    out.push(`${entry.key}=${valStr}${commentSuffix}`);
  }

  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

function checkGitignoreFilePatterns(gitignoreContent: string, targetFile: string): boolean {
  let ignored = false;
  for (const rawLine of gitignoreContent.split(/\r?\n/)) {
    let pattern = rawLine.trim();
    if (!pattern || pattern.startsWith("#")) continue;

    let negate = false;
    if (pattern.startsWith("!")) {
      negate = true;
      pattern = pattern.slice(1).trim();
    }
    pattern = pattern.replace(/^\//, "");
    if (!pattern || pattern.endsWith("/")) continue;

    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]");
    const re = new RegExp(`^${escaped}$`);
    if (re.test(targetFile)) {
      ignored = !negate;
    }
  }
  return ignored;
}

async function isFileGitignored(projectRealRoot: string, file: string): Promise<boolean> {
  if (existsSync(join(projectRealRoot, ".git"))) {
    try {
      const proc = Bun.spawn(["git", "check-ignore", "-q", "--", file], {
        cwd: projectRealRoot,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      const code = await proc.exited;
      return code === 0;
    } catch {
      // Fallback to manual .gitignore parse
    }
  }

  const giPath = join(projectRealRoot, ".gitignore");
  if (!existsSync(giPath)) return false;
  try {
    const raw = await readFile(giPath, "utf8");
    return checkGitignoreFilePatterns(raw, file);
  } catch {
    return false;
  }
}

async function atomicWriteFile(absPath: string, content: string, mode: number): Promise<void> {
  await mkdir(dirname(absPath), { recursive: true });
  const tempPath = join(dirname(absPath), `.cfg-tmp-${crypto.randomUUID()}`);
  try {
    await writeFile(tempPath, content, { encoding: "utf8", mode });
    await chmod(tempPath, mode).catch(() => undefined);
    await rename(tempPath, absPath);
    await chmod(absPath, mode).catch(() => undefined);
  } catch (err) {
    await unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

function validateAllowedEnvFile(raw: string): AllowedEnvFile {
  if (!ALLOWED_ENV_SET.has(raw)) {
    throw new ConfigManagerError(
      "ENV_FILE_FORBIDDEN",
      `Only ${ALLOWED_ENV_FILES.join(", ")} are allowed.`,
      403
    );
  }
  return raw as AllowedEnvFile;
}

function validateRulePath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^\/+/, "");
  if (cleaned.includes("\\") || cleaned.includes("\0") || cleaned.includes("..")) {
    throw new PathJailError("Invalid rule path.", 403);
  }
  if (cleaned === "AGENTS.md") return "AGENTS.md";
  if (cleaned.startsWith(".agent/rules/")) {
    const fileName = cleaned.slice(".agent/rules/".length);
    if (fileName.includes("/") || !RULE_FILENAME_RE.test(fileName)) {
      throw new ConfigManagerError(
        "INVALID_RULE_PATH",
        "Rule files under .agent/rules/ must be flat markdown files (e.g. .agent/rules/style.md).",
        400
      );
    }
    return `.agent/rules/${fileName}`;
  }
  throw new ConfigManagerError(
    "INVALID_RULE_PATH",
    "Rules must be either 'AGENTS.md' or '.agent/rules/<name>.md'.",
    403
  );
}

function validateSkillName(rawName: string): string {
  const cleaned = rawName.trim();
  if (
    cleaned.includes("/") ||
    cleaned.includes("\\") ||
    cleaned.includes("\0") ||
    cleaned.includes("..")
  ) {
    throw new PathJailError("Invalid skill name.", 403);
  }
  const parsed = SkillNameSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigManagerError(
      "INVALID_SKILL_NAME",
      "Skill name may only contain letters, numbers, '.', '_', and '-' (flat directory name).",
      400
    );
  }
  return parsed.data;
}

function extractSkillDescription(content: string): string | undefined {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!fmMatch?.[1]) return undefined;
  const descMatch = /^description:\s*(.+)$/m.exec(fmMatch[1]);
  if (!descMatch?.[1]) return undefined;
  const cleaned = descMatch[1].trim().replace(/^["']|["']$/g, "");
  return cleaned ? cleaned.slice(0, 200) : undefined;
}

export class ConfigManager {
  private readonly projectsRoot: string;
  private readonly mcpConfigPath: string;
  private readonly mcpDisplayPath = "~/.gemini/config/mcp_config.json";

  constructor(projectsRoot: string, mcpConfigPath: string) {
    this.projectsRoot = projectsRoot;
    this.mcpConfigPath = mcpConfigPath;
  }

  private async resolveProject(projectName: string): Promise<string> {
    const candidate = join(this.projectsRoot, projectName);
    try {
      return await resolveProjectDir(this.projectsRoot, candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new ConfigManagerError("PROJECT_NOT_FOUND", `Project '${projectName}' not found.`, 404);
      }
      throw err;
    }
  }

  // ---------- .env ----------

  async readEnv(projectName: string, rawFile: string): Promise<EnvConfigResponse> {
    const file = validateAllowedEnvFile(rawFile);
    const projectRealRoot = await this.resolveProject(projectName);
    const resolved = await resolveNoFollowInProjectJail(projectRealRoot, file, {
      allowEmpty: false,
      mustExist: false,
    });
    if (resolved.isSymlink) {
      throw new PathJailError("Symlinked env files are forbidden.", 403);
    }

    const gitignored = await isFileGitignored(projectRealRoot, file);
    if (!existsSync(resolved.absPath)) {
      return {
        project: projectName,
        file,
        exists: false,
        gitignored,
        entries: [],
      };
    }

    const info = await stat(resolved.absPath);
    if (!info.isFile() || info.size > MAX_ENV_BYTES) {
      throw new ConfigManagerError("INVALID_ENV_FILE", "Env file is not a valid readable file.", 400);
    }

    const content = await readFile(resolved.absPath, "utf8");
    const entries: EnvEntry[] = [];
    for (const line of parseEnvLines(content)) {
      if (line.kind === "entry") {
        entries.push({
          key: line.key,
          value: line.value,
          ...(line.comment ? { comment: line.comment } : {}),
        });
      }
    }

    // Never log env values!
    return {
      project: projectName,
      file,
      exists: true,
      gitignored,
      entries,
    };
  }

  async writeEnv(
    projectName: string,
    rawFile: string,
    entries: EnvEntry[]
  ): Promise<EnvConfigResponse> {
    const file = validateAllowedEnvFile(rawFile);
    const projectRealRoot = await this.resolveProject(projectName);
    const resolved = await resolveNoFollowInProjectJail(projectRealRoot, file, {
      allowEmpty: false,
      mustExist: false,
    });
    if (resolved.isSymlink) {
      throw new PathJailError("Symlinked env files are forbidden.", 403);
    }

    let existing = "";
    if (existsSync(resolved.absPath)) {
      const info = await lstat(resolved.absPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new PathJailError("Target env file must be a regular file.", 403);
      }
      existing = await readFile(resolved.absPath, "utf8");
    }

    const serialized = serializeEnvPreservingComments(existing, entries);
    if (Buffer.byteLength(serialized, "utf8") > MAX_ENV_BYTES) {
      throw new ConfigManagerError("ENV_TOO_LARGE", "Serialized env file exceeds 256 KB limit.", 413);
    }

    const mode = file === ".env.example" ? 0o644 : 0o600;
    await atomicWriteFile(resolved.absPath, serialized, mode);

    const gitignored = await isFileGitignored(projectRealRoot, file);
    return {
      project: projectName,
      file,
      exists: true,
      gitignored,
      entries: entries.map((e) => ({
        key: e.key,
        value: e.value,
        ...(e.comment ? { comment: e.comment } : {}),
      })),
    };
  }

  // ---------- Agent Rules ----------

  async listRules(projectName: string): Promise<RuleFileRecord[]> {
    const projectRealRoot = await this.resolveProject(projectName);
    const rules: RuleFileRecord[] = [];

    const readOne = async (relPath: string, name: string): Promise<void> => {
      const resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
        allowEmpty: false,
        mustExist: false,
      });
      if (resolved.isSymlink || !existsSync(resolved.absPath)) return;
      const info = await stat(resolved.absPath);
      if (!info.isFile() || info.size > MAX_RULE_BYTES) return;
      const content = await readFile(resolved.absPath, "utf8");
      rules.push({
        path: relPath,
        name,
        content,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      });
    };

    await readOne("AGENTS.md", "AGENTS.md");

    const rulesDirRel = ".agent/rules";
    try {
      const dirResolved = await resolveNoFollowInProjectJail(projectRealRoot, rulesDirRel, {
        allowEmpty: false,
        mustExist: true,
      });
      if (!dirResolved.isSymlink) {
        const dirInfo = await stat(dirResolved.absPath);
        if (dirInfo.isDirectory()) {
          const items = await readdir(dirResolved.absPath, { withFileTypes: true });
          items.sort((a, b) => a.name.localeCompare(b.name));
          for (const item of items) {
            if (!item.isFile() || item.isSymbolicLink()) continue;
            if (!RULE_FILENAME_RE.test(item.name)) continue;
            await readOne(`.agent/rules/${item.name}`, item.name);
          }
        }
      }
    } catch {
      // .agent/rules/ does not exist yet
    }

    return rules;
  }

  async writeRule(projectName: string, rawPath: string, content: string): Promise<RuleFileRecord> {
    const relPath = validateRulePath(rawPath);
    if (Buffer.byteLength(content, "utf8") > MAX_RULE_BYTES) {
      throw new ConfigManagerError("RULE_TOO_LARGE", "Rule file exceeds 256 KB limit.", 413);
    }

    const projectRealRoot = await this.resolveProject(projectName);
    const resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
      allowEmpty: false,
      mustExist: false,
    });
    if (resolved.isSymlink) {
      throw new PathJailError("Symlinked rule files are forbidden.", 403);
    }

    await atomicWriteFile(resolved.absPath, content, 0o644);
    const info = await stat(resolved.absPath);
    const name = relPath === "AGENTS.md" ? "AGENTS.md" : relPath.slice(".agent/rules/".length);
    return {
      path: relPath,
      name,
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
    };
  }

  async deleteRule(projectName: string, rawPath: string): Promise<{ path: string; deleted: true }> {
    const relPath = validateRulePath(rawPath);
    const projectRealRoot = await this.resolveProject(projectName);
    let resolved: { absPath: string; relPath: string; isSymlink: boolean };
    try {
      resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
        allowEmpty: false,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new ConfigManagerError("RULE_NOT_FOUND", `Rule '${relPath}' not found.`, 404);
      }
      throw err;
    }
    if (resolved.isSymlink) {
      throw new PathJailError("Symlinked rule files are forbidden.", 403);
    }

    await unlink(resolved.absPath);
    return { path: relPath, deleted: true };
  }

  // ---------- Project Skills (.agent/skills/<name>/SKILL.md) ----------

  async listSkills(projectName: string): Promise<SkillFileRecord[]> {
    const projectRealRoot = await this.resolveProject(projectName);
    const skills: SkillFileRecord[] = [];

    let skillsDirResolved: { absPath: string; relPath: string; isSymlink: boolean };
    try {
      skillsDirResolved = await resolveNoFollowInProjectJail(projectRealRoot, ".agent/skills", {
        allowEmpty: false,
        mustExist: true,
      });
    } catch {
      return skills;
    }

    if (skillsDirResolved.isSymlink) return skills;
    const skillsDirStat = await stat(skillsDirResolved.absPath).catch(() => null);
    if (!skillsDirStat?.isDirectory()) return skills;

    const entries = await readdir(skillsDirResolved.absPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const parsedName = SkillNameSchema.safeParse(entry.name);
      if (!parsedName.success) continue;

      const relPath = `.agent/skills/${parsedName.data}/SKILL.md`;
      const resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
        allowEmpty: false,
        mustExist: false,
      });
      if (resolved.isSymlink || !existsSync(resolved.absPath)) continue;
      const info = await stat(resolved.absPath).catch(() => null);
      if (!info?.isFile() || info.size > MAX_SKILL_BYTES) continue;

      const content = await readFile(resolved.absPath, "utf8");
      const description = extractSkillDescription(content);
      skills.push({
        name: parsedName.data,
        path: relPath,
        ...(description ? { description } : {}),
        content,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      });
    }

    return skills;
  }

  async writeSkill(projectName: string, rawName: string, content: string): Promise<SkillFileRecord> {
    const name = validateSkillName(rawName);
    if (Buffer.byteLength(content, "utf8") > MAX_SKILL_BYTES) {
      throw new ConfigManagerError("SKILL_TOO_LARGE", "Skill file exceeds 256 KB limit.", 413);
    }

    const projectRealRoot = await this.resolveProject(projectName);
    const dirRel = `.agent/skills/${name}`;
    const skillDirResolved = await resolveNoFollowInProjectJail(projectRealRoot, dirRel, {
      allowEmpty: false,
      mustExist: false,
    });
    if (skillDirResolved.isSymlink) {
      throw new PathJailError("Symlinked skill directories are forbidden.", 403);
    }

    const relPath = `${dirRel}/SKILL.md`;
    const resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
      allowEmpty: false,
      mustExist: false,
    });
    if (resolved.isSymlink) {
      throw new PathJailError("Symlinked skill files are forbidden.", 403);
    }

    await atomicWriteFile(resolved.absPath, content, 0o644);
    const info = await stat(resolved.absPath);
    const description = extractSkillDescription(content);
    return {
      name,
      path: relPath,
      ...(description ? { description } : {}),
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
    };
  }

  async deleteSkill(projectName: string, rawName: string): Promise<{ name: string; deleted: true }> {
    const name = validateSkillName(rawName);
    const projectRealRoot = await this.resolveProject(projectName);
    const dirRel = `.agent/skills/${name}`;
    const relPath = `${dirRel}/SKILL.md`;

    let resolved: { absPath: string; relPath: string; isSymlink: boolean };
    try {
      resolved = await resolveNoFollowInProjectJail(projectRealRoot, relPath, {
        allowEmpty: false,
        mustExist: true,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new ConfigManagerError("SKILL_NOT_FOUND", `Skill '${name}' not found.`, 404);
      }
      throw err;
    }
    if (resolved.isSymlink) {
      throw new PathJailError("Symlinked skill files are forbidden.", 403);
    }

    await unlink(resolved.absPath);
    await rmdir(dirname(resolved.absPath)).catch(() => undefined);
    return { name, deleted: true };
  }

  // ---------- MCP Config (verified agy 1.6.4 path: ~/.gemini/config/mcp_config.json) ----------

  async readMcpConfig(): Promise<{
    path: string;
    exists: boolean;
    config: McpConfig;
  }> {
    if (!existsSync(this.mcpConfigPath)) {
      return {
        path: this.mcpDisplayPath,
        exists: false,
        config: { mcpServers: {} },
      };
    }

    const info = await lstat(this.mcpConfigPath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ConfigManagerError("INVALID_MCP_FILE", "MCP config path must be a regular file.", 403);
    }

    const raw = await readFile(this.mcpConfigPath, "utf8");
    if (raw.trim() === "") {
      // Fresh agy 1.6.4 initializes an empty 0-byte mcp_config.json
      return {
        path: this.mcpDisplayPath,
        exists: true,
        config: { mcpServers: {} },
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw new ConfigManagerError("INVALID_MCP_JSON", "Existing mcp_config.json is invalid JSON.", 500);
    }

    const validated = McpConfigSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new ConfigManagerError(
        "INVALID_MCP_SCHEMA",
        `Existing mcp_config.json failed validation: ${validated.error.issues.map((i) => i.message).join("; ")}`,
        500
      );
    }

    return {
      path: this.mcpDisplayPath,
      exists: true,
      config: validated.data,
    };
  }

  async writeMcpConfig(rawBody: unknown): Promise<{
    ok: true;
    path: string;
    config: McpConfig;
  }> {
    const validated = McpConfigSchema.safeParse(rawBody);
    if (!validated.success) {
      const detail = validated.error.issues
        .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
        .join("; ");
      throw new ConfigManagerError("INVALID_MCP_SCHEMA", detail, 400);
    }

    if (existsSync(this.mcpConfigPath)) {
      const info = await lstat(this.mcpConfigPath);
      if (info.isSymbolicLink()) {
        throw new ConfigManagerError("INVALID_MCP_FILE", "MCP config path must not be a symlink.", 403);
      }
    }

    // Atomic write with mode 0600 matching `agy mcp`
    const serialized = `${JSON.stringify(validated.data, null, 2)}\n`;
    await atomicWriteFile(this.mcpConfigPath, serialized, 0o600);

    return {
      ok: true,
      path: this.mcpDisplayPath,
      config: validated.data,
    };
  }
}
