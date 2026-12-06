import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {basename, dirname, join, relative, resolve, sep} from "node:path";
import ignore from "ignore";
import {parse as parseYaml} from "yaml";
import {stripBom} from "@supernova/agent-runtime/lib/json-text";
import {realPath} from "@supernova/agent-runtime/lib/real-path";

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];
const AGENTS_DIR = ".agents";

type IgnoreMatcher = ReturnType<typeof ignore>;

export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
  readonly baseDir: string;
  readonly disableModelInvocation: boolean;
}

export interface Diagnostic {
  readonly message: string;
  readonly path: string;
}

function toPosixPath(path: string): string {
  return path.split(sep).join("/");
}

function prefixIgnorePattern(line: string, prefix: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) return null;

  let pattern = line;
  let negated = false;
  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }
  if (pattern.startsWith("/")) pattern = pattern.slice(1);

  const prefixed = prefix ? `${prefix}${pattern}` : pattern;
  return negated ? `!${prefixed}` : prefixed;
}

function addIgnoreRules(ig: IgnoreMatcher, dir: string, rootDir: string): void {
  const relativeDir = relative(rootDir, dir);
  const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : "";
  for (const filename of IGNORE_FILE_NAMES) {
    const ignorePath = join(dir, filename);
    if (!existsSync(ignorePath)) continue;
    try {
      const patterns = readFileSync(ignorePath, "utf-8")
        .split(/\r?\n/)
        .map((line) => prefixIgnorePattern(line, prefix))
        .filter((line): line is string => Boolean(line));
      if (patterns.length > 0) ig.add(patterns);
    } catch {
      // An unreadable ignore file ignores nothing.
    }
  }
}

function parseFrontmatter(content: string): Record<string, unknown> {
  const normalized = stripBom(content).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---")) return {};
  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) return {};
  return (parseYaml(normalized.slice(4, endIndex)) ?? {}) as Record<string, unknown>;
}

function validateName(name: string): string[] {
  const errors: string[] = [];
  if (name.length > MAX_NAME_LENGTH) errors.push(`name exceeds ${MAX_NAME_LENGTH} characters (${name.length})`);
  if (!/^[a-z0-9-]+$/.test(name)) errors.push("name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)");
  if (name.startsWith("-") || name.endsWith("-")) errors.push("name must not start or end with a hyphen");
  if (name.includes("--")) errors.push("name must not contain consecutive hyphens");
  return errors;
}

function validateDescription(description: unknown): string[] {
  if (typeof description !== "string" || description.trim() === "") return ["description is required"];
  if (description.length > MAX_DESCRIPTION_LENGTH) return [`description exceeds ${MAX_DESCRIPTION_LENGTH} characters (${description.length})`];
  return [];
}

function loadSkillFromFile(filePath: string, diagnostics: Diagnostic[]): Skill | undefined {
  const isDeclaredSkill = basename(filePath) === "SKILL.md";
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = parseFrontmatter(readFileSync(filePath, "utf-8"));
  } catch (error) {
    if (isDeclaredSkill) diagnostics.push({message: error instanceof Error ? error.message : "failed to parse skill file", path: filePath});
    return undefined;
  }

  const description = frontmatter.description;
  const hasDescription = typeof description === "string" && description.trim() !== "";
  if (!isDeclaredSkill && !hasDescription) return undefined;

  const skillDir = dirname(filePath);
  for (const message of validateDescription(description)) diagnostics.push({message, path: filePath});
  const name = (typeof frontmatter.name === "string" && frontmatter.name) || basename(skillDir);
  for (const message of validateName(name)) diagnostics.push({message, path: filePath});
  // A skill with warnings still loads; one without a description cannot be offered.
  if (!hasDescription) return undefined;

  return {name, description, filePath, baseDir: skillDir, disableModelInvocation: frontmatter["disable-model-invocation"] === true};
}

/** A directory holding SKILL.md is not searched further. */
function loadSkillsFromDir(dir: string, includeRootFiles: boolean, diagnostics: Diagnostic[], ignoreMatcher?: IgnoreMatcher, rootDir?: string): Skill[] {
  const skills: Skill[] = [];
  if (!existsSync(dir)) return skills;

  const root = rootDir ?? dir;
  const ig = ignoreMatcher ?? ignore();
  addIgnoreRules(ig, dir, root);

  try {
    const entries = readdirSync(dir, {withFileTypes: true});
    const declared = entries.find((entry) => entry.name === "SKILL.md");
    if (declared) {
      const fullPath = join(dir, declared.name);
      let isFile = declared.isFile();
      if (declared.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          isFile = false;
        }
      }
      if (isFile && !ig.ignores(toPosixPath(relative(root, fullPath)))) {
        const skill = loadSkillFromFile(fullPath, diagnostics);
        if (skill) skills.push(skill);
        return skills;
      }
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const fullPath = join(dir, entry.name);
      let isDirectory = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDirectory = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      if (ig.ignores(isDirectory ? `${relPath}/` : relPath)) continue;
      if (isDirectory) {
        skills.push(...loadSkillsFromDir(fullPath, false, diagnostics, ig, root));
        continue;
      }
      if (!isFile || !includeRootFiles || !entry.name.endsWith(".md")) continue;
      const skill = loadSkillFromFile(fullPath, diagnostics);
      if (skill) skills.push(skill);
    }
  } catch {
    // An unreadable directory holds no skills.
  }
  return skills;
}

function findRepositoryRoot(startDir: string): string | undefined {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function ancestorSkillDirs(startDir: string): string[] {
  const dirs: string[] = [];
  const start = resolve(startDir);
  const repositoryRoot = findRepositoryRoot(start);
  let dir = start;
  for (;;) {
    dirs.push(join(dir, AGENTS_DIR, "skills"));
    if (repositoryRoot && dir === repositoryRoot) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs;
}

/** A name's first skill wins, the user's `~/.agents/skills` before the project's. */
export function loadSkills(input: {readonly cwd: string; readonly home: string}): {readonly skills: Skill[]; readonly diagnostics: Diagnostic[]} {
  const diagnostics: Diagnostic[] = [];
  const byName = new Map<string, Skill>();
  const seenFiles = new Set<string>();
  const userDir = join(input.home, AGENTS_DIR, "skills");
  const dirs = [userDir, ...ancestorSkillDirs(input.cwd).filter((dir) => realPath(dir) !== realPath(userDir))];
  for (const dir of dirs) {
    for (const skill of loadSkillsFromDir(dir, true, diagnostics)) {
      const file = realPath(skill.filePath);
      if (seenFiles.has(file)) continue;
      const winner = byName.get(skill.name);
      if (winner) {
        diagnostics.push({message: `name "${skill.name}" collision: ${winner.filePath} is used`, path: skill.filePath});
        continue;
      }
      byName.set(skill.name, skill);
      seenFiles.add(file);
    }
  }
  return {skills: [...byName.values()], diagnostics};
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function formatSkillsForPrompt(skills: readonly Skill[], fileReadTool: "read" | "bash"): string {
  const visible = skills.filter((skill) => !skill.disableModelInvocation);
  if (visible.length === 0) return "";
  const lines = [
    "\n\nThe following skills provide specialized instructions for specific tasks.",
    fileReadTool === "read"
      ? "Use the read tool to load a skill's file when the task matches its description."
      : "Use bash to load a skill's file when the task matches its description.",
    "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
    "",
    "<available_skills>",
  ];
  for (const skill of visible) {
    lines.push(
      "  <skill>",
      `    <name>${escapeXml(skill.name)}</name>`,
      `    <description>${escapeXml(skill.description)}</description>`,
      `    <location>${escapeXml(skill.filePath)}</location>`,
      "  </skill>"
    );
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}
