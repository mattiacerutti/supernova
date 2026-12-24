import {mkdir, mkdtemp, rename, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {compile} from "@earendil-works/pi-schema";
import {SkillSuggestions} from "@supernova/contracts/services/workspace/schemas";
import {WorkspaceDirectoryService} from "@supernova/contracts/services/workspace/services";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {createPiTestRuntime, waitUntil} from "@tests/support/test-runtime";
import {startTestServerHost} from "@tests/support/server-host";

async function writeSkill(dir: string, name: string, description: string): Promise<void> {
  await mkdir(join(dir, name), {recursive: true});
  await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`);
}

describe("workspace directory", () => {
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

    const service = await server.client.get(WorkspaceDirectoryService, {path: project}, context);
    const watch = await service.skills.watch(context);
    watch.start(async () => undefined);
    return {
      close: async () => {
        await watch.stop();
        service.release();
        await server.close();
      },
      suggestions: () => {
        expect(compile(SkillSuggestions).errors(service.skills.value)).toEqual([]);
        return service.skills.value;
      },
    };
  }

  it("offers the user's and the project's .agents skills up to the repository root, each once, titled for the menu", async () => {
    await writeSkill(join(project, ".agents", "skills"), "code-review", "Review a diff");
    await writeSkill(join(home, "repo", ".agents", "skills"), "repo-skill", "From the repository root");
    await writeSkill(join(home, ".agents", "skills"), "release-notes", "Draft release notes");
    await writeSkill(join(home, "repo", "packages", ".agents", "skills"), "release-notes", "Shadowed by the user");
    const runtime = await connect();
    try {
      const items = runtime.suggestions();

      expect(items.map(({kind, name, subtitle, title}) => ({kind, name, subtitle, title})).toSorted((left, right) => left.name.localeCompare(right.name))).toEqual([
        {kind: "skill", name: "code-review", subtitle: "Review a diff", title: "Code Review"},
        {kind: "skill", name: "release-notes", subtitle: "Draft release notes", title: "Release Notes"},
        {kind: "skill", name: "repo-skill", subtitle: "From the repository root", title: "Repo Skill"},
      ]);
      await writeSkill(join(project, ".agents", "skills"), "code-review", "Updated description");
      await waitUntil(() => expect(runtime.suggestions().find((item) => item.name === "code-review")?.subtitle).toBe("Updated description"), {timeoutMs: 6000});
      expect(runtime.suggestions().map((item) => item.id)).toEqual(items.map((item) => item.id));
    } finally {
      await runtime.close();
    }
  });

  it("reads no skills from Supernova's own folders or the project's .supernova folder", async () => {
    await writeSkill(join(home, ".supernova", "skills"), "supernova-skill", "In the data root");
    await writeSkill(join(project, ".supernova", "skills"), "project-supernova-skill", "In the project's .supernova");
    await writeSkill(join(project, ".pi", "skills"), "pi-skill", "In the project's .pi");
    const runtime = await connect();
    try {
      expect(runtime.suggestions()).toEqual([]);
    } finally {
      await runtime.close();
    }
  });

  it("loads the directory's extensions and refreshes credentials only when listing models", async () => {
    const extension = join(project, "provider.ts");
    await writeFile(extension, 'export default (pi) => { pi.registerProvider("anthropic", {name: "Project Anthropic"}); };');
    await mkdir(join(project, ".supernova"));
    await writeFile(join(project, ".supernova", "settings.json"), JSON.stringify({extensions: [extension]}));
    const pi = await createPiTestRuntime();
    try {
      const directory = await pi.server.client.get(WorkspaceDirectoryService, {path: project}, context);
      try {
        expect(pi.refreshCount).toBe(0);
        const models = await directory.models(context);
        expect(pi.refreshCount).toBe(1);
        expect(models).toContainEqual(expect.objectContaining({id: "claude-sonnet", name: "Claude Sonnet", providerId: "anthropic", providerName: "Project Anthropic"}));
      } finally {
        directory.release();
      }
    } finally {
      await pi.unregister();
    }
  });

  it.skipIf(process.platform === "win32")("follows edits to the target of a linked SKILL.md", async () => {
    const dir = join(project, ".agents", "skills", "notes");
    const target = join(home, "notes.md");
    await mkdir(dir, {recursive: true});
    await writeFile(target, "---\ndescription: Original\n---\n");
    await symlink(target, join(dir, "SKILL.md"));
    const runtime = await connect();
    try {
      expect(runtime.suggestions()[0]?.subtitle).toBe("Original");
      await writeFile(target, "---\ndescription: New content\n---\n");
      await waitUntil(() => expect(runtime.suggestions()[0]?.subtitle).toBe("New content"), {timeoutMs: 6000});
    } finally {
      await runtime.close();
    }
  });

  it("follows creation, atomic replacement and removal of a linked skill without reopening", async () => {
    const runtime = await connect();
    try {
      expect(runtime.suggestions()).toEqual([]);
      const dir = join(project, ".agents", "skills");
      await writeSkill(home, "linked", "First description");
      await mkdir(dir, {recursive: true});
      await symlink(join(home, "linked"), join(dir, "linked"), "junction");
      await waitUntil(() => expect(runtime.suggestions()[0]?.subtitle).toBe("First description"), {timeoutMs: 6000});
      await writeFile(join(home, "new.md"), "---\nname: linked\ndescription: Replacement\n---\n");
      await rename(join(home, "new.md"), join(home, "linked", "SKILL.md"));
      await waitUntil(() => expect(runtime.suggestions()[0]?.subtitle).toBe("Replacement"), {timeoutMs: 6000});
      await rm(dir, {recursive: true});
      await waitUntil(() => expect(runtime.suggestions()).toEqual([]), {timeoutMs: 6000});
    } finally {
      await runtime.close();
    }
  });
});
