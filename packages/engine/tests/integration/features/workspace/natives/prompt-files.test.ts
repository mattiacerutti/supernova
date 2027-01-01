import {chmodSync, mkdirSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {SystemMessage} from "@earendil-works/pi-ai";
import {ChatService} from "@supernova/contracts/services/chat/services";
import {WorkspaceDirectoryService} from "@supernova/contracts/services/workspace/services";
import {CatalogNative} from "@supernova/engine/features/catalog/contract";
import * as discovery from "@supernova/engine/features/workspace/lib/prompt/skills";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createPiTestRuntime, fauxAssistantMessage, selectedModelReference, waitUntil} from "@tests/support/test-runtime";

const watched = {timeoutMs: 6000};

describe("a workspace's live prompt", () => {
  let pi: Awaited<ReturnType<typeof createPiTestRuntime>>;
  let instructions: string;
  let skills: string;

  function skill(description: string, body = "First body") {
    mkdirSync(join(skills, "review"), {recursive: true});
    writeFileSync(join(skills, "review", "SKILL.md"), `---\nname: review\ndescription: ${description}\n---\n${body}`);
  }

  async function send(sessionId: string) {
    let system: SystemMessage[] = [];
    pi.faux.setResponses([
      (request) => {
        system = request.messages.filter((message) => message.role === "system");
        return fauxAssistantMessage("Done.");
      },
    ]);
    await pi.sendMessage({sessionId, message: "Continue", modelReference: selectedModelReference});
    expect(system.length).toBeGreaterThan(0);
    return system;
  }

  beforeEach(async () => {
    pi = await createPiTestRuntime();
    instructions = join(pi.defaultProjectRoot, "AGENTS.md");
    skills = join(pi.defaultProjectRoot, ".agents", "skills");
    writeFileSync(instructions, "Initial guidance");
    skill("Review the diff");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await pi.unregister();
  });

  it("waits for one retry when the first request lands during an editor's file replacement", async () => {
    renameSync(skills, `${skills}.old`);
    writeFileSync(skills, "not a directory");
    const load = discovery.loadSkills;
    vi.spyOn(discovery, "loadSkills").mockImplementationOnce((...args) => {
      try {
        return load(...args);
      } finally {
        rmSync(skills);
        renameSync(`${skills}.old`, skills);
      }
    });
    const {info} = await pi.createSession();
    const [system] = await send(info.id);
    expect(system?.sections?.project_context).toContain("Initial guidance");
    expect(system?.sections?.skills).toContain("Review the diff");
    expect(pi.reports).toEqual([]);
  });

  it("releases the prompt when session initialization fails after discovery", async () => {
    const catalog = (await pi.server.serverHost.host.registry(CatalogNative, context)).value!.value;
    const record = await catalog.create({id: "broken", projectPath: pi.defaultProjectRoot});
    const settings = join(record.projectPath, ".supernova");
    mkdirSync(settings, {recursive: true});
    writeFileSync(join(settings, "settings.json"), "{broken");
    const opens = vi.spyOn(pi.promptFiles, "watch");
    const chat = pi.server.client.hold(ChatService, {sessionId: record.id, conversationId: record.conversation}, context);
    try {
      await waitUntil(() => expect(chat.state.value.kind).toBe("failed"), watched);
      expect(opens).toHaveBeenCalled();
    } finally {
      chat.release();
      await pi.chat.stop(record.id);
    }

    // A leaked holder would supply the earlier snapshot despite the failed read.
    renameSync(skills, `${skills}.old`);
    writeFileSync(skills, "not a directory");
    const prompt = await pi.promptFiles.watch(record.projectPath);
    try {
      expect(prompt.current().skills).toEqual([]);
    } finally {
      await prompt.close();
    }
  });

  it("keeps the first system message and changes only the relevant section, never the skill body", async () => {
    const {info} = await pi.createSession();
    const prompt = await pi.promptFiles.watch(info.cwd);
    try {
      const first = await send(info.id);
      expect(first).toHaveLength(1);
      expect(first[0]?.sections?.project_context).toContain("Initial guidance");
      expect(first[0]?.sections?.skills).toContain("Review the diff");

      const before = prompt.current();
      skill("Review the diff", "Updated body");
      await waitUntil(() => expect(prompt.current()).not.toBe(before), watched);
      expect(await send(info.id)).toEqual(first);

      writeFileSync(instructions, "Updated guidance");
      await waitUntil(() => expect(prompt.current().contextFiles.at(-1)?.content).toBe("Updated guidance"), watched);
      const changed = await send(info.id);
      expect(changed).toHaveLength(2);
      expect(changed[0]).toEqual(first[0]);
      expect(changed[1]?.sections).toEqual({project_context: expect.stringContaining("Updated guidance")});

      rmSync(skills, {recursive: true});
      await waitUntil(() => expect(prompt.current().skills).toEqual([]), watched);
      const removed = await send(info.id);
      expect(removed.at(-1)?.sections).toEqual({skills: null});
    } finally {
      await prompt.close();
    }
  });

  it("shares the last complete load across chats and the picker until the last holder leaves", async () => {
    const directory = await pi.server.client.get(WorkspaceDirectoryService, {path: pi.defaultProjectRoot}, context);
    const watch = await directory.skills.watch(context);
    watch.start(async () => undefined);
    try {
      const {info} = await pi.createSession();
      await send(info.id);
      await pi.chat.stop(info.id);
      skill("Still watching");
      await waitUntil(() => expect(directory.skills.value[0]?.subtitle).toBe("Still watching"), watched);

      // Only a new, independent scan would see the incomplete workspace.
      renameSync(skills, `${skills}.old`);
      writeFileSync(skills, "not a directory");
      writeFileSync(instructions, "Must not leak into the prompt");
      const next = await pi.createSession();
      const [system] = await send(next.info.id);
      expect(system?.sections?.skills).toContain("Still watching");
      expect(system?.sections?.project_context).toContain("Initial guidance");
      expect(pi.reports).toEqual([]);
      await pi.chat.stop(next.info.id);
    } finally {
      await watch.stop();
      directory.release();
    }
    const fresh = await pi.createSession();
    const [system] = await send(fresh.info.id);
    expect(system?.sections?.skills).toBeUndefined();
    await send(fresh.info.id);
    expect(pi.reports).toEqual(["Could not load instructions and skills. Continuing without them for now."]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps both consumers on the previous load when only instructions fail", async () => {
    const {info} = await pi.createSession();
    const directory = await pi.server.client.get(WorkspaceDirectoryService, {path: info.cwd}, context);
    const watch = await directory.skills.watch(context);
    watch.start(async () => undefined);
    try {
      const initial = await send(info.id);
      const warning = vi.spyOn(console, "warn");
      chmodSync(instructions, 0);
      skill("New description");
      await waitUntil(() => expect(warning).toHaveBeenCalledWith(expect.stringContaining("EACCES")), watched);
      expect(directory.skills.value[0]?.subtitle).toBe("Review the diff");
      expect(await send(info.id)).toEqual(initial);
      chmodSync(instructions, 0o600);
      writeFileSync(instructions, "Restored instructions");
      await waitUntil(() => expect(directory.skills.value[0]?.subtitle).toBe("New description"), watched);
      expect((await send(info.id)).at(-1)?.sections).toEqual({
        project_context: expect.stringContaining("Restored instructions"),
        skills: expect.stringContaining("New description"),
      });
    } finally {
      chmodSync(instructions, 0o600);
      await watch.stop();
      directory.release();
    }
  });
});
