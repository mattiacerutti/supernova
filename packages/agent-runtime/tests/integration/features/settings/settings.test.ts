import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {getConfiguration} from "@supernova/agent-runtime/features/settings/settings";
import {PROJECT_SETTINGS_DIR, SettingsFiles} from "@supernova/agent-runtime/features/settings/natives/settings-files";

let root: string;
let dataRoot: string;
let projectPath: string;
let globalFile: string;
let projectFile: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "supernova-configuration-"));
  dataRoot = join(root, ".supernova");
  projectPath = join(root, "project");
  await mkdir(dataRoot);
  await mkdir(join(projectPath, PROJECT_SETTINGS_DIR), {recursive: true});
  globalFile = join(dataRoot, "settings.json");
  projectFile = join(projectPath, PROJECT_SETTINGS_DIR, "settings.json");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, {recursive: true, force: true});
});

// One reader per call, as a fresh start would: the last-good fallback is a running server's (tested below).
function configuration(path?: string) {
  return getConfiguration(new SettingsFiles(dataRoot), {projectPath: path});
}

describe("client-safe configuration", () => {
  it("returns no configured defaults when settings files are absent", async () => {
    expect(JSON.parse(JSON.stringify(configuration(projectPath)))).toEqual({modelDefaults: {}});
  });

  it("returns only typed client settings, merged per project and without rewriting files", async () => {
    const global = JSON.stringify({
      defaultProvider: "provider",
      defaultModel: "global-model",
      defaultThinkingLevel: "high",
      shellCommandPrefix: "export SECRET=private",
      httpProxy: "http://user:password@proxy.invalid",
      extensions: ["must-not-load.ts"],
      packages: ["npm:must-not-install"],
      supernova: {secret: "private"},
    });
    const project = JSON.stringify({defaultModel: "project-model", defaultThinkingLevel: "off"});
    await writeFile(globalFile, global);
    await writeFile(projectFile, project);

    expect(configuration(projectPath)).toEqual({modelDefaults: {providerId: "provider", modelId: "project-model", thinkingLevel: "off"}});
    expect(configuration()).toEqual({modelDefaults: {providerId: "provider", modelId: "global-model", thinkingLevel: "high"}});
    expect(configuration(join(root, "another-project"))).toEqual({modelDefaults: {providerId: "provider", modelId: "global-model", thinkingLevel: "high"}});
    expect(await readFile(globalFile, "utf8")).toBe(global);
    expect(await readFile(projectFile, "utf8")).toBe(project);
  });

  it("merges per-model reasoning defaults by key without changing the global configuration or files", async () => {
    const global = JSON.stringify({modelThinkingLevels: {"a/model": "high", "b/model": "low"}});
    const project = JSON.stringify({modelThinkingLevels: {"a/model": "off", "c/model": "max"}});
    await writeFile(globalFile, global);
    await writeFile(projectFile, project);

    expect(configuration(projectPath).modelDefaults.modelThinkingLevels).toEqual({"a/model": "off", "b/model": "low", "c/model": "max"});
    expect(configuration().modelDefaults.modelThinkingLevels).toEqual({"a/model": "high", "b/model": "low"});
    expect(await readFile(globalFile, "utf8")).toBe(global);
    expect(await readFile(projectFile, "utf8")).toBe(project);
  });

  it("does not consult the server working directory's project configuration for a global request", async () => {
    await writeFile(globalFile, JSON.stringify({defaultModel: "global-model"}));
    await writeFile(projectFile, "invalid project JSON");
    vi.spyOn(process, "cwd").mockReturnValue(projectPath);

    expect(JSON.parse(JSON.stringify(configuration()))).toEqual({modelDefaults: {modelId: "global-model"}});
  });

  it.each([
    {name: "malformed JSON", content: '{"secret": "private"'},
    {name: "invalid model type", content: JSON.stringify({defaultModel: {secret: "private"}})},
    {name: "invalid provider type", content: JSON.stringify({defaultProvider: 123})},
    {name: "invalid reasoning level", content: JSON.stringify({defaultThinkingLevel: "private"})},
    {name: "invalid per-model reasoning level", content: JSON.stringify({modelThinkingLevels: {"a/model": "private"}})},
    {name: "invalid per-model reasoning value type", content: JSON.stringify({modelThinkingLevels: {"a/model": 123}})},
  ])("fails with a sanitized message for $name", async ({content}) => {
    await writeFile(projectFile, content);
    let error: unknown;
    try {
      configuration(projectPath);
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({message: "Unable to load configuration. Check the global and project settings.json files and model defaults."});
    expect(error).not.toHaveProperty("cause");
    expect(JSON.stringify(error)).not.toContain("private");
  });

  it.each([
    {name: "a group that is not an object", settings: {compaction: true}, key: "compaction"},
    {name: "a count below its bound", settings: {retry: {provider: {maxRetries: -1}}}, key: "retry.provider.maxRetries"},
    {name: "a string that is a number", settings: {defaultModel: 42}, key: "defaultModel"},
    {name: "an unknown thinking level", settings: {defaultThinkingLevel: "huge"}, key: "defaultThinkingLevel"},
    {name: "an unknown transport", settings: {transport: "carrier-pigeon"}, key: "transport"},
  ])("refuses $name at start, naming the key", async ({settings, key}) => {
    await writeFile(globalFile, JSON.stringify(settings));
    expect(() => new SettingsFiles(dataRoot)).toThrow(new RegExp(`Invalid settings: .*${key.replaceAll(".", "\\.")}`));
  });

  it("accepts the keys Supernova does not read, inside its groups too, as Pi writes them", async () => {
    await writeFile(
      globalFile,
      JSON.stringify({
        packages: ["npm:x"],
        npmCommand: ["npm"],
        theme: "dark",
        compaction: {reserveTokens: 1000, modelOverrides: {"anthropic/claude": {reserveTokens: 5}}},
        images: {autoResize: false, blockImages: true},
        retry: {provider: {maxRetries: 1, someLaterKey: true}},
      })
    );
    const settings = new SettingsFiles(dataRoot).current();
    expect([settings.compactionReserveTokens, settings.imageAutoResize, settings.providerRetry.maxRetries]).toEqual([1000, false, 1]);
  });

  it("merges a project's nested settings over the global ones key by key", async () => {
    await writeFile(globalFile, JSON.stringify({compaction: {enabled: false, keepRecentTokens: 5000}, retry: {provider: {timeoutMs: 9000}}}));
    await writeFile(projectFile, JSON.stringify({compaction: {reserveTokens: 1000}, retry: {provider: {maxRetries: 2}}}));
    const settings = new SettingsFiles(dataRoot).for(projectPath);

    expect([settings.compactionEnabled, settings.compactionKeepRecentTokens, settings.compactionReserveTokens]).toEqual([false, 5000, 1000]);
    expect(settings.providerRetry).toEqual({timeoutMs: 9000, maxRetries: 2, maxRetryDelayMs: 60000});
  });

  it("reads edits on the next request, and keeps the last good settings when an edit breaks the file", async () => {
    const files = new SettingsFiles(dataRoot);
    const read = () => getConfiguration(files, {projectPath}).modelDefaults.modelId;
    await writeFile(globalFile, JSON.stringify({defaultModel: "before"}));
    expect(read()).toBe("before");
    await writeFile(globalFile, JSON.stringify({defaultModel: "after", padding: "changes the size"}));
    expect(read()).toBe("after");

    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writeFile(globalFile, "{broken");
    expect(read()).toBe("after");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("The last good settings stay in use."));

    // A wrong type breaks it the same way.
    await writeFile(globalFile, JSON.stringify({defaultModel: 42}));
    expect(read()).toBe("after");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("defaultModel: "));

    // Hand-edited files may hold comments and trailing commas.
    await writeFile(globalFile, '{\n  // the model\n  "defaultModel": "fixed",\n}');
    expect(read()).toBe("fixed");
  });
});
