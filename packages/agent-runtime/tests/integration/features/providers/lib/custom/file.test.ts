import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import type {Api, Model, Provider} from "@earendil-works/pi-ai";
import {fauxAssistantMessage, fauxProvider, InMemoryCredentialStore, InMemoryModelsStore} from "@earendil-works/pi-ai";
import {Providers} from "@supernova/agent-runtime/features/providers/natives/providers";

/** A built-in provider as pi-ai ships one: two chat models, an environment key. */
function shipped(): {readonly provider: Provider; readonly faux: ReturnType<typeof fauxProvider>} {
  const faux = fauxProvider({
    provider: "shipped",
    models: [
      {id: "m1", name: "Shipped M1", contextWindow: 1000, maxTokens: 100},
      {id: "m2", name: "Shipped M2", contextWindow: 2000, maxTokens: 200},
    ],
  });
  const provider: Provider = {
    ...faux.provider,
    name: "Shipped",
    baseUrl: "https://shipped.example",
    auth: {apiKey: {name: "Shipped key", resolve: async ({credential}) => (credential?.key ? {auth: {apiKey: credential.key}} : undefined)}},
  };
  return {provider, faux};
}

describe("models.json", () => {
  const dirs: string[] = [];
  const environment = {...process.env};
  afterEach(async () => {
    process.env = {...environment};
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, {recursive: true, force: true})));
  });

  async function load(file: unknown) {
    const dir = await mkdtemp(join(tmpdir(), "supernova-models-file-"));
    dirs.push(dir);
    const modelsPath = join(dir, "models.json");
    const write = (value: unknown) => writeFile(modelsPath, typeof value === "string" ? value : JSON.stringify(value));
    await write(file);
    const {provider, faux} = shipped();
    const providers = new Providers({credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), modelsPath, providers: [provider]});
    await providers.refresh({allowNetwork: false});
    return {providers, models: providers.models, faux, write};
  }

  it.each([
    {
      name: "a custom provider's models, with defaults for what a definition leaves out",
      file: {providers: {local: {baseUrl: "http://localhost:8080/v1", api: "openai-completions", apiKey: "k", models: [{id: "llama"}]}}},
      provider: "local",
      expected: [{id: "llama", name: "llama", api: "openai-completions", baseUrl: "http://localhost:8080/v1", contextWindow: 128000, maxTokens: 16384, reasoning: false}],
    },
    {
      name: "a built-in model's fields changed by modelOverrides, its other models untouched",
      file: {providers: {shipped: {modelOverrides: {m1: {name: "Renamed", contextWindow: 5000, cost: {input: 2, imageOutput: 30}}}}}},
      provider: "shipped",
      expected: [
        {id: "m1", name: "Renamed", contextWindow: 5000, cost: {input: 2, output: 0, imageOutput: 30}},
        {id: "m2", name: "Shipped M2", contextWindow: 2000},
      ],
    },
    {
      name: "a built-in provider's base URL on every model, and a custom model added beside them",
      file: {providers: {shipped: {baseUrl: "https://proxy.example", models: [{id: "m3", contextWindow: 3000}]}}},
      provider: "shipped",
      expected: [
        {id: "m1", baseUrl: "https://proxy.example"},
        {id: "m2", baseUrl: "https://proxy.example"},
        {id: "m3", baseUrl: "https://proxy.example", contextWindow: 3000},
      ],
    },
  ])("applies $name", async ({file, provider, expected}) => {
    const {models, providers} = await load(file);
    expect(providers.error()).toBeUndefined();
    expect(models.getModels(provider)).toEqual(
      expected.map((model) => expect.objectContaining({...model, ...("cost" in model ? {cost: expect.objectContaining(model.cost)} : {})}))
    );
  });

  it.each([
    {name: "a literal", apiKey: "sk-literal", env: {}, key: "sk-literal", source: {configured: true, source: "config"}},
    {name: "an environment variable", apiKey: "$LOCAL_KEY", env: {LOCAL_KEY: "sk-env"}, key: "sk-env", source: {configured: true, source: "environment", label: "LOCAL_KEY"}},
    {
      name: "a braced variable inside text",
      apiKey: "pre-${LOCAL_KEY}-post",
      env: {LOCAL_KEY: "x"},
      key: "pre-x-post",
      source: {configured: true, source: "environment", label: "LOCAL_KEY"},
    },
    {name: "escaped $ and !", apiKey: "$$5$!", env: {}, key: "$5!", source: {configured: true, source: "config"}},
    {name: "a command's output", apiKey: "!echo sk-command", env: {}, key: "sk-command", source: {configured: true, source: "config"}},
  ])("reads an API key from $name", async ({apiKey, env, key, source}) => {
    Object.assign(process.env, env);
    const {models, providers} = await load({providers: {local: {baseUrl: "http://localhost:1/v1", api: "openai-completions", apiKey, models: [{id: "m"}]}}});

    expect(providers.authStatus("local")).toEqual(source);
    expect((await models.getAuth("local"))?.auth.apiKey).toBe(key);
  });

  it("leaves a provider whose key variable is missing unconnected, and its request fails naming the variable", async () => {
    const {models, providers} = await load({providers: {local: {baseUrl: "http://localhost:1/v1", api: "openai-completions", apiKey: "$MISSING_KEY", models: [{id: "m"}]}}});

    expect(providers.authStatus("local")).toEqual({configured: false});
    await expect(models.getAuth("local")).rejects.toThrow(/environment variable: MISSING_KEY/);
  });

  it("sends provider headers, a model's own headers over them, and a bearer header from the key", async () => {
    process.env.TEAM = "core";
    const {models} = await load({
      providers: {
        local: {
          baseUrl: "http://localhost:1/v1",
          api: "openai-completions",
          apiKey: "sk-1",
          authHeader: true,
          headers: {"X-Team": "$TEAM", "X-Shared": "provider"},
          models: [{id: "m", headers: {"x-shared": "model"}}],
        },
      },
    });
    const model = models.getModel("local", "m")!;

    expect((await models.getAuth(model))?.auth.headers).toEqual({"X-Team": "core", "x-shared": "model", Authorization: "Bearer sk-1"});
  });

  it("streams a model of a built-in provider's own api through that provider", async () => {
    const {models, faux} = await load({providers: {shipped: {apiKey: "sk-1", modelOverrides: {m1: {name: "Renamed"}}}}});
    faux.setResponses([fauxAssistantMessage("from shipped")]);

    const reply = await models.completeSimple(models.getModel("shipped", "m1") as Model<Api>, {messages: [{role: "user", content: "hi", timestamp: 0}]});

    expect(reply.content).toEqual([{type: "text", text: "from shipped"}]);
  });

  it("adds a self-hosted Radius gateway as its own provider", async () => {
    const {models, providers} = await load({providers: {"radius-team": {name: "Team Radius", oauth: "radius", baseUrl: "https://radius.team.example/v1"}}});

    expect(providers.error()).toBeUndefined();
    expect(models.getProvider("radius-team")).toMatchObject({name: "Team Radius"});
    expect(models.getProvider("radius-team")?.auth.oauth).toBeDefined();
  });

  it.each([
    {name: "invalid JSON", file: "{broken", error: "Failed to parse models.json"},
    {name: "a wrong type", file: {providers: {local: {baseUrl: 5}}}, error: "providers.local.baseUrl"},
    {name: "a provider with nothing to apply", file: {providers: {shipped: {}}}, error: 'Provider "shipped": Provider shipped: must specify'},
    {name: "a custom model without an api", file: {providers: {local: {baseUrl: "http://localhost:1/v1", apiKey: "k", models: [{id: "m"}]}}}, error: 'no "api" specified'},
  ])("shows $name as an error, keeping the built-in providers", async ({file, error}) => {
    const {models, providers} = await load(file);

    expect(providers.error()).toContain(error);
    expect(models.getModels("shipped").map((model) => model.name)).toEqual(["Shipped M1", "Shipped M2"]);
  });

  it("keeps the last valid file in use when an edit breaks it, and shows the error", async () => {
    const {models, providers, write} = await load({providers: {shipped: {modelOverrides: {m1: {name: "Before"}}}}});

    await write("{broken");
    await providers.refresh({allowNetwork: false});
    expect(providers.error()).toContain("Failed to parse models.json");
    expect(models.getModel("shipped", "m1")?.name).toBe("Before");

    await write({providers: {shipped: {modelOverrides: {m1: {name: "After"}}}}});
    await providers.refresh({allowNetwork: false});
    expect(providers.error()).toBeUndefined();
    expect(models.getModel("shipped", "m1")?.name).toBe("After");
  });

  it("ignores keys Supernova does not read", async () => {
    const {models, providers} = await load({
      $schema: "https://pi.dev/models.schema.json",
      providers: {local: {baseUrl: "http://localhost:1/v1", api: "openai-completions", apiKey: "k", piOnly: true, models: [{id: "chat", laterField: 1}]}},
    });

    expect(providers.error()).toBeUndefined();
    expect(models.getModels("local").map((model) => model.id)).toEqual(["chat"]);
  });
});
