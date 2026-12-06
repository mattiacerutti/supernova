import {existsSync, readFileSync, statSync} from "node:fs";
import {basename, dirname, join, posix, resolve, win32} from "node:path";
import {stripBom} from "@supernova/agent-runtime/lib/json-text";
import {realPath} from "@supernova/agent-runtime/lib/real-path";

const AGENTS_DIR = ".agents";
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];

export interface ContextFile {
  readonly path: string;
  readonly content: string;
}

function loadContextFileFromDir(dir: string): ContextFile | undefined {
  for (const filename of INSTRUCTION_FILES) {
    const path = join(dir, filename);
    try {
      if (!statSync(path).isFile()) continue;
      return {path, content: stripBom(readFileSync(path, "utf-8"))};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Warning: Could not read ${path}: ${error}`);
    }
  }
  return undefined;
}

interface GitPaths {
  readonly repoDir: string;
  readonly commonGitDir: string;
}

function findGitPaths(cwd: string): GitPaths | undefined {
  let dir = cwd;
  for (;;) {
    const gitPath = join(dir, ".git");
    if (existsSync(gitPath)) {
      try {
        const stats = statSync(gitPath);
        if (stats.isDirectory()) return existsSync(join(gitPath, "HEAD")) ? {repoDir: dir, commonGitDir: gitPath} : undefined;
        const content = readFileSync(gitPath, "utf8").trim();
        if (!content.startsWith("gitdir: ")) return undefined;
        const gitDir = resolve(dir, content.slice(8).trim());
        if (!existsSync(join(gitDir, "HEAD"))) return undefined;
        const commonDirPath = join(gitDir, "commondir");
        return {repoDir: dir, commonGitDir: existsSync(commonDirPath) ? resolve(gitDir, readFileSync(commonDirPath, "utf8").trim()) : gitDir};
      } catch {
        return undefined;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

// Windows paths compare case-insensitively, as its filesystem does.
function comparisonKey(path: string): string {
  const api = process.platform === "win32" ? win32 : posix;
  const resolved = api.resolve(path);
  return api === win32 ? resolved.toLowerCase() : resolved;
}

function pathsEqual(left: string, right: string): boolean {
  return comparisonKey(left) === comparisonKey(right);
}

function isWithin(parent: string, child: string): boolean {
  const parentKey = comparisonKey(parent);
  const childKey = comparisonKey(child);
  if (childKey === parentKey) return true;
  const separator = process.platform === "win32" ? win32.sep : posix.sep;
  return childKey.startsWith(parentKey.endsWith(separator) ? parentKey : `${parentKey}${separator}`);
}

/** A worktree nested in its main repository has its own copy of the repository's AGENTS.md: load only one. */
function findShadowedContextFile(cwd: string): string | undefined {
  const gitPaths = findGitPaths(cwd);
  if (!gitPaths) return undefined;
  const commonGitDir = realPath(gitPaths.commonGitDir);
  const worktreeRoot = realPath(gitPaths.repoDir);
  const mainRepoRoot = dirname(commonGitDir);
  if (!isWithin(mainRepoRoot, worktreeRoot) || pathsEqual(worktreeRoot, mainRepoRoot)) return undefined;
  if (!pathsEqual(realPath(join(mainRepoRoot, ".git")), commonGitDir)) return undefined;
  const worktreeContextFile = loadContextFileFromDir(worktreeRoot);
  return worktreeContextFile ? join(mainRepoRoot, basename(worktreeContextFile.path)) : undefined;
}

/** In prompt order: outermost first, so the project's own instructions come last. */
export function loadContextFiles(input: {readonly cwd: string; readonly home: string}): ContextFile[] {
  const files: ContextFile[] = [];
  const seen = new Set<string>();
  const shared = loadContextFileFromDir(join(input.home, AGENTS_DIR));
  if (shared) {
    files.push(shared);
    seen.add(shared.path);
  }

  const ancestors: ContextFile[] = [];
  const cwd = resolve(input.cwd);
  const shadowed = findShadowedContextFile(cwd);
  let dir = cwd;
  for (;;) {
    const file = loadContextFileFromDir(dir);
    const isShadowed = shadowed !== undefined && file !== undefined && pathsEqual(join(realPath(dir), basename(file.path)), shadowed);
    if (file && !isShadowed && !seen.has(file.path)) {
      ancestors.unshift(file);
      seen.add(file.path);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [...files, ...ancestors];
}
