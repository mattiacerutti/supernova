import {execFileSync} from "node:child_process";
import {chmodSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {cleanupTempDirs} from "@tests/support/async";
import {promptLayout} from "@tests/support/prompt-layout";
import {loadContextFiles} from "@supernova/agent-runtime/features/workspace/lib/prompt/instructions";

const tempDirs: string[] = [];
const layout = (files: Readonly<Record<string, string>>) => promptLayout(tempDirs, files);

afterEach(() => {
  vi.restoreAllMocks();
  cleanupTempDirs(tempDirs);
});

describe("instructions", () => {
  it.each<{readonly name: string; readonly files: Readonly<Record<string, string>>; readonly expected: readonly string[]}>([
    {
      name: "the user's, then each folder's from the outermost to the project's",
      files: {".agents/AGENTS.md": "user", "code/AGENTS.md": "code", "code/repo/AGENTS.md": "repo", "code/repo/app/AGENTS.md": "app"},
      expected: [".agents/AGENTS.md", "code/AGENTS.md", "code/repo/AGENTS.md", "code/repo/app/AGENTS.md"],
    },
    {
      name: "CLAUDE.md where a folder has no AGENTS.md, and AGENTS.md where it has both",
      files: {"code/repo/CLAUDE.md": "repo claude", "code/repo/app/AGENTS.md": "app agents", "code/repo/app/CLAUDE.md": "app claude"},
      expected: ["code/repo/CLAUDE.md", "code/repo/app/AGENTS.md"],
    },
    {
      name: "none, without Pi's locations",
      files: {".pi/agent/AGENTS.md": "pi", "code/repo/app/.pi/AGENTS.md": "project pi"},
      expected: [],
    },
  ])("reads $name", ({files, expected}) => {
    const {home, project} = layout(files);
    const loaded = loadContextFiles({cwd: project, home});
    expect(loaded.map((file) => file.path)).toEqual(expected.map((path) => join(home, path)));
    expect(loaded.map((file) => file.content)).toEqual(expected.map((path) => files[path]));
  });

  it("reads the project's again on each load, so an edit or a deletion shows at once", () => {
    const {home, project} = layout({"code/repo/app/AGENTS.md": "before"});
    expect(loadContextFiles({cwd: project, home}).map((file) => file.content)).toEqual(["before"]);
    writeFileSync(join(project, "AGENTS.md"), "after");
    expect(loadContextFiles({cwd: project, home}).map((file) => file.content)).toEqual(["after"]);
    rmSync(join(project, "AGENTS.md"));
    expect(loadContextFiles({cwd: project, home})).toEqual([]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("warns about an unreadable file and keeps the others", () => {
    const {home, project} = layout({".agents/AGENTS.md": "user", "code/repo/app/AGENTS.md": "app"});
    const unreadable = join(home, ".agents", "AGENTS.md");
    chmodSync(unreadable, 0o000);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(loadContextFiles({cwd: project, home}).map((file) => file.content)).toEqual(["app"]);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(`Could not read ${unreadable}`));
    } finally {
      chmodSync(unreadable, 0o600);
    }
  });

  it("reads a worktree nested in its main repository once: its own copy, not the main one's", () => {
    const {home, repo} = layout({"code/repo/AGENTS.md": "main"});
    const git = (...args: string[]) => execFileSync("git", args, {cwd: repo, stdio: "ignore"});
    rmSync(join(repo, ".git"), {recursive: true});
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
    const worktree = join(repo, ".worktrees", "feature");
    git("worktree", "add", "-q", worktree);
    writeFileSync(join(worktree, "AGENTS.md"), "worktree");

    expect(loadContextFiles({cwd: worktree, home}).map((file) => file.content)).toEqual(["worktree"]);
  });
});
