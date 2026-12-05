import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {compile} from "@earendil-works/pi-schema";
import {ListComposerSuggestionsResult} from "@supernova/contracts/services/sessions/procedures";
import {SessionsService} from "@supernova/contracts/services/sessions/services";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {startTestServerHost} from "@tests/support/server-host";

async function writeSkill(dir: string, name: string, description: string): Promise<void> {
  await mkdir(join(dir, name), {recursive: true});
  await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`);
}

describe("composer suggestions", () => {
  let home: string;
  let project: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "supernova-suggestions-home-"));
    project = join(home, "repo", "packages", "app");
    await mkdir(join(home, "repo", ".git"), {recursive: true});
    await mkdir(project, {recursive: true});
  });

  afterEach(async () => {
    await rm(home, {force: true, recursive: true});
  });

  async function connect() {
    const root = join(home, ".supernova");
    const server = await startTestServerHost({root, home: () => home});
    const service = await server.client.get(SessionsService, {clientId: "composer"}, context);
    if (service.variant !== "owner") throw new Error("The owner's variant did not bind.");
    return {
      root,
      close: () => server.close(),
      suggestions: async (projectPath = project) => {
        const result = await service.listComposerSuggestions({projectPath}, context);
        expect(compile(ListComposerSuggestionsResult).errors(result)).toEqual([]);
        return result.items.map((item) => {
          if (item.kind !== "skill") throw new Error(`Unexpected ${item.kind} suggestion.`);
          return item;
        });
      },
    };
  }

  it("offers the user's and the project's .agents skills up to the repository root, each once, titled for the menu", async () => {
    await writeSkill(join(project, ".agents", "skills"), "code-review", "Review a diff");
    await writeSkill(join(home, "repo", ".agents", "skills"), "repo-skill", "From the repository root");
    await writeSkill(join(home, ".agents", "skills"), "release-notes", "Draft release notes");
    // Above the repository root: not the project's.
    await writeSkill(join(home, ".agents-above"), "unused", "Unused");
    const runtime = await connect();
    try {
      const items = await runtime.suggestions();

      expect(items.map(({kind, name, subtitle, title}) => ({kind, name, subtitle, title})).toSorted((left, right) => left.name.localeCompare(right.name))).toEqual([
        {kind: "skill", name: "code-review", subtitle: "Review a diff", title: "Code Review"},
        {kind: "skill", name: "release-notes", subtitle: "Draft release notes", title: "Release Notes"},
        {kind: "skill", name: "repo-skill", subtitle: "From the repository root", title: "Repo Skill"},
      ]);
      // Ids are stable across reads, so a selected reference survives a reload.
      expect((await runtime.suggestions()).map((item) => item.id)).toEqual(items.map((item) => item.id));
    } finally {
      await runtime.close();
    }
  });

  it("reads no skills from Supernova's own folders or the project's .supernova folder", async () => {
    const runtime = await connect();
    try {
      await writeSkill(join(runtime.root, "skills"), "supernova-skill", "In the data root");
      await writeSkill(join(project, ".supernova", "skills"), "project-supernova-skill", "In the project's .supernova");
      await writeSkill(join(project, ".pi", "skills"), "pi-skill", "In the project's .pi");
      expect(await runtime.suggestions()).toEqual([]);
    } finally {
      await runtime.close();
    }
  });

  it("shows a skill added on disk at the next read", async () => {
    await writeSkill(join(project, ".agents", "skills"), "first", "First skill");
    const runtime = await connect();
    try {
      expect((await runtime.suggestions()).map((item) => item.name)).toEqual(["first"]);
      await writeSkill(join(project, ".agents", "skills"), "second", "Second skill");
      expect((await runtime.suggestions()).map((item) => item.name).toSorted()).toEqual(["first", "second"]);
    } finally {
      await runtime.close();
    }
  });
});
