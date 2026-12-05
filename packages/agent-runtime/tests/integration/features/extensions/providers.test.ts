import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {ExtensionsService} from "@supernova/contracts/services/extensions/services";
import {ProvidersService} from "@supernova/contracts/services/providers/services";
import {SessionsService} from "@supernova/contracts/services/sessions/services";
import {assistantTexts, createPiTestRuntime, waitUntil} from "@tests/support/test-runtime";

/**
 * A provider as Pi packages register one (`pi-provider-kiro`): its own API through `streamSimple`, an OAuth login and
 * an API key from the environment.
 */
const PROVIDER_EXTENSION = String.raw`
import {createAssistantMessageEventStream} from "@earendil-works/pi-ai";
export default function (pi) {
  pi.registerProvider("acme-ext", {
    name: "Acme (extension)",
    baseUrl: "https://acme.example",
    api: "acme-api",
    apiKey: "$ACME_EXT_KEY",
    models: [{id: "acme-1", name: "Acme One", reasoning: false, input: ["text"], cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 1000, maxTokens: 100}],
    oauth: {
      name: "Acme SSO",
      login: async (callbacks) => ({access: await callbacks.onPrompt({message: "Code"}), refresh: "r", expires: Date.now() + 3600000}),
      refreshToken: async (credential) => credential,
      getApiKey: (credential) => credential.access,
    },
    // Its own API, answering with the key it was given, as a provider package's stream does.
    streamSimple: (model, _context, options) => {
      const stream = createAssistantMessageEventStream();
      const message = {role: "assistant", content: [{type: "text", text: "Key: " + options?.apiKey}], api: model.api, provider: model.provider, model: model.id,
        usage: {input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}}, stopReason: "stop", timestamp: Date.now()};
      queueMicrotask(() => {
        stream.push({type: "start", partial: message});
        stream.push({type: "done", reason: "stop", message});
      });
      return stream;
    },
  });
}
`;

describe("providers from Pi extensions", () => {
  const dirs: string[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
    delete process.env.ACME_EXT_KEY;
    await Promise.all(dirs.map((dir) => rm(dir, {recursive: true, force: true})));
  });

  async function runtime() {
    const dir = await mkdtemp(join(tmpdir(), "supernova-provider-extension-"));
    dirs.push(dir);
    const extensionPath = join(dir, "acme.ts");
    await writeFile(extensionPath, PROVIDER_EXTENSION);
    const pi = await createPiTestRuntime({extensionPaths: [extensionPath]});
    cleanups.push(() => pi.unregister());
    return pi;
  }

  it("lists an extension's provider and models once the project's extensions load, and streams through its own API", async () => {
    process.env.ACME_EXT_KEY = "env-key";
    const pi = await runtime();

    const sessions = await pi.server.client.get(SessionsService, {clientId: "extension-models"}, context);
    if (sessions.variant !== "owner") throw new Error("The owner's variant did not bind.");
    const models = await sessions.listModels({projectPath: pi.defaultProjectRoot}, context);
    expect(models).toEqual(expect.arrayContaining([expect.objectContaining({id: "acme-1", providerId: "acme-ext", providerName: "Acme (extension)"})]));

    const {info} = await pi.createSession();
    const {session} = await pi.sendMessage({
      message: "Hi",
      modelReference: {providerId: "acme-ext", id: "acme-1", thinkingLevel: "off"},
      sessionId: info.id,
      captureCheckpoints: false,
    });
    expect(assistantTexts(session).at(-1)).toBe("Key: env-key");
  });

  it("offers the extension's OAuth login and stores its credential in the server's store", async () => {
    const pi = await runtime();
    const sessions = await pi.server.client.get(SessionsService, {clientId: "extension-login"}, context);
    if (sessions.variant !== "owner") throw new Error("The owner's variant did not bind.");
    await sessions.listModels({projectPath: pi.defaultProjectRoot}, context);

    const providers = await pi.server.client.get(ProvidersService, {}, context);
    if (providers.variant !== "owner") throw new Error("The owner's variant did not bind.");
    cleanups.push(async () => providers.release());
    await waitUntil(() => expect(providers.providers.value.map((provider) => provider.id)).toContain("acme-ext"));
    const {attemptId} = await providers.start({providerId: "acme-ext", authType: "oauth"}, context);
    await waitUntil(() => expect(providers.login.value?.prompt).toBeTruthy());
    await providers.answer({attemptId, promptId: providers.login.value!.prompt!.id, value: "token-1"}, context);
    await waitUntil(() => expect(providers.login.value?.status).toBe("success"));

    expect(await pi.modelRuntime.listCredentials()).toEqual(expect.arrayContaining([{providerId: "acme-ext", type: "oauth"}]));
  });
});

describe("updating Pi extensions", () => {
  it("loads a project's extensions again after an update, and reports an extension that fails to load", async () => {
    const dir = await mkdtemp(join(tmpdir(), "supernova-extension-update-"));
    const extensionPath = join(dir, "versioned.ts");
    await writeFile(
      extensionPath,
      `export default function (pi) { pi.registerProvider("versioned", {name: "Version 1", baseUrl: "https://v.example", api: "openai-completions", apiKey: "k", models: [{id: "m", name: "M", reasoning: false, input: ["text"], cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 1000, maxTokens: 100}]}); }`
    );
    const pi = await createPiTestRuntime({extensionPaths: [extensionPath]});
    try {
      const sessions = await pi.server.client.get(SessionsService, {clientId: "update"}, context);
      const extensions = await pi.server.client.get(ExtensionsService, {}, context);
      if (sessions.variant !== "owner" || extensions.variant !== "owner") throw new Error("The owner's variants did not bind.");
      const providerName = async () => (await sessions.listModels({projectPath: pi.defaultProjectRoot}, context)).find((model) => model.providerId === "versioned")?.providerName;

      expect(await providerName()).toBe("Version 1");
      await writeFile(extensionPath, (await readFile(extensionPath, "utf8")).replace("Version 1", "Version 2"));
      // Loaded once per project until an update.
      expect(await providerName()).toBe("Version 1");
      expect(await extensions.update(context)).toBeNull();
      expect(await providerName()).toBe("Version 2");

      await writeFile(extensionPath, "export default function() { throw new Error('extension exploded'); }\n");
      await extensions.update(context);
      await expect(sessions.listModels({projectPath: pi.defaultProjectRoot}, context)).rejects.toMatchObject({message: expect.stringContaining("versioned.ts")});
    } finally {
      await pi.unregister();
      await rm(dir, {recursive: true, force: true});
    }
  });
});
