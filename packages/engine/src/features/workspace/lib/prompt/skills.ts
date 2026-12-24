import {existsSync, readdirSync, readFileSync, statSync} from "node:fs";
import {basename, dirname, join, relative, resolve, sep} from "node:path";
import ignore from "ignore";
import {parse as parseYaml} from "yaml";
import {stripBom} from "@supernova/engine/lib/json-text";
import {realPath} from "@supernova/engine/lib/real-path";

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
    if (!statSync(ignorePath, {throwIfNoEntry: false})?.isFile()) continue;
    const patterns = readFileSync(ignorePath, "utf-8")
      .split(/\r?\n/)
      .map((line) => prefixIgnorePattern(line, prefix))
      .filter((line): line is string => Boolean(line));
    if (patterns.length > 0) ig.add(patterns);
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
  const content = readFileSync(filePath, "utf-8");
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = parseFrontmatter(content);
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
function loadSkillsFromDir(root: string, diagnostics: Diagnostic[], paths: Set<string>): Skill[] {
  const skills: Skill[] = [];
  const visited = new Set<string>();
  const ig = ignore();

  function visit(dir: string): void {
    paths.add(dir);
    const target = realPath(dir);
    if (visited.has(target)) return;
    visited.add(target);
    if (!statSync(dir, {throwIfNoEntry: false})) return;

    const entries = readdirSync(dir, {withFileTypes: true});
    addIgnoreRules(ig, dir, root);
    // Preserve precedence and prompt order even when the filesystem reorders entries.
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const declared = entries.find((entry) => entry.name === "SKILL.md");
    if (declared) {
      const file = join(dir, declared.name);
      if (declared.isSymbolicLink()) paths.add(file);
      if (statSync(file, {throwIfNoEntry: false})?.isFile() && !ig.ignores(toPosixPath(relative(root, file)))) {
        const skill = loadSkillFromFile(file, diagnostics);
        if (skill) skills.push(skill);
        return;
      }
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      const stats = entry.isSymbolicLink() ? statSync(path, {throwIfNoEntry: false}) : entry;
      const rel = toPosixPath(relative(root, path));
      if (ig.ignores(stats?.isDirectory() ? `${rel}/` : rel)) continue;
      // Pi follows a link when it is a target, but not when listing its parent.
      if (entry.isSymbolicLink()) paths.add(path);
      if (stats?.isDirectory()) visit(path);
      else if (stats?.isFile() && dir === root && entry.name.endsWith(".md")) {
        const skill = loadSkillFromFile(path, diagnostics);
        if (skill) skills.push(skill);
      }
    }
  }

  visit(root);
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
export function loadSkills(input: {readonly cwd: string; readonly home: string}, paths = new Set<string>()): {readonly skills: Skill[]; readonly diagnostics: Diagnostic[]} {
  const diagnostics: Diagnostic[] = [];
  const byName = new Map<string, Skill>();
  const seenFiles = new Set<string>();
  const userDir = join(input.home, AGENTS_DIR, "skills");
  const dirs = [userDir, ...ancestorSkillDirs(input.cwd).filter((dir) => realPath(dir) !== realPath(userDir))];
  for (const dir of dirs) {
    for (const skill of loadSkillsFromDir(dir, diagnostics, paths)) {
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
