import {join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {cleanupTempDirs} from "@tests/support/async";
import {promptLayout} from "@tests/support/prompt-layout";
import {loadSkills} from "@supernova/agent-runtime/features/workspace/lib/prompt/skills";

const tempDirs: string[] = [];
const layout = (files: Readonly<Record<string, string>>) => promptLayout(tempDirs, files);

afterEach(() => {
  vi.restoreAllMocks();
  cleanupTempDirs(tempDirs);
});

function skill(name: string, description = `${name} description`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\nBody of ${name}`;
}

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
