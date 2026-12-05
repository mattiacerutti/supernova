import {execFileSync} from "node:child_process";
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {loadContextFiles, loadSkills} from "@supernova/agent-runtime/features/chat/lib/prompt/discovery";
import {cleanupTempDirs} from "@tests/support/async";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  cleanupTempDirs(tempDirs);
});

/** `home/` and `home/code/repo/app`, a project inside a Git repository, with `files` written relative to `home/`. */
function layout(files: Readonly<Record<string, string>>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "supernova-discovery-")));
  tempDirs.push(home);
  const repo = join(home, "code", "repo");
  mkdirSync(join(repo, ".git"), {recursive: true});
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  const project = join(repo, "app");
  mkdirSync(project, {recursive: true});
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), {recursive: true});
    writeFileSync(join(home, path), content);
  }
  return {home, repo, project};
}

function skill(name: string, description = `${name} description`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\nBody of ${name}`;
}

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

describe("skills", () => {
  it.each<{readonly name: string; readonly files: Readonly<Record<string, string>>; readonly expected: readonly string[]}>([
    {
      name: "the user's and each folder's up to the repository root, not above it",
      files: {
        ".agents/skills/user/SKILL.md": skill("user"),
        "code/repo/.agents/skills/repo/SKILL.md": skill("repo"),
        "code/repo/app/.agents/skills/app/SKILL.md": skill("app"),
        "code/.agents/skills/above/SKILL.md": skill("above"),
      },
      expected: ["user", "app", "repo"],
    },
    {
      name: "a name's first one: the user's before the project's",
      files: {".agents/skills/shared/SKILL.md": skill("shared", "from the user"), "code/repo/app/.agents/skills/shared/SKILL.md": skill("shared", "from the project")},
      expected: ["shared"],
    },
    {
      name: "a Markdown file at a skills folder's root, but not below it",
      files: {".agents/skills/root.md": skill("root"), ".agents/skills/nested/notes.md": skill("notes")},
      expected: ["root"],
    },
    {
      name: "none from Pi's locations",
      files: {".pi/agent/skills/pi/SKILL.md": skill("pi"), "code/repo/app/.pi/skills/project-pi/SKILL.md": skill("project-pi")},
      expected: [],
    },
  ])("loads $name", ({files, expected}) => {
    const {home, project} = layout(files);
    expect(loadSkills({cwd: project, home}).skills.map((loaded) => loaded.name)).toEqual(expected);
  });

  it.each([
    {name: "no description", content: "---\nname: broken\n---\nBody", message: "description is required"},
    {name: "an invalid name", content: skill("Not_Valid"), message: "name contains invalid characters"},
  ])("reports a skill with $name", ({content, message}) => {
    const {home, project} = layout({".agents/skills/broken/SKILL.md": content});
    const {diagnostics} = loadSkills({cwd: project, home});
    expect(diagnostics).toEqual([expect.objectContaining({message: expect.stringContaining(message), path: join(home, ".agents/skills/broken/SKILL.md")})]);
  });

  it("reports the name that collides, naming the skill that is used", () => {
    const {home, project} = layout({".agents/skills/shared/SKILL.md": skill("shared"), "code/repo/app/.agents/skills/shared/SKILL.md": skill("shared")});
    const {skills, diagnostics} = loadSkills({cwd: project, home});
    expect(skills.map((loaded) => loaded.description)).toEqual(["shared description"]);
    expect(diagnostics).toEqual([
      {message: `name "shared" collision: ${join(home, ".agents/skills/shared/SKILL.md")} is used`, path: join(project, ".agents/skills/shared/SKILL.md")},
    ]);
  });
});
