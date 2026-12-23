import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {SettingsService} from "@supernova/contracts/services/settings/services";
import {startTestServerHost} from "@tests/support/server-host";
import {PROJECT_SETTINGS_DIR} from "@supernova/agent-runtime/features/settings/natives/settings-files";

let server: Awaited<ReturnType<typeof startTestServerHost>>;
let settings: SettingsService;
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
  server = await startTestServerHost({root: dataRoot, home: () => root});
  settings = await server.client.get(SettingsService, {}, context);
});

afterEach(async () => {
  vi.restoreAllMocks();
  settings.release();
  await server.close();
  await rm(root, {recursive: true, force: true});
});

describe("client-safe configuration", () => {
  it("returns no configured defaults when settings files are absent", async () => {
    expect(await settings.get({projectPath}, context)).toEqual({modelDefaults: {}});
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

    expect(await settings.get({projectPath}, context)).toEqual({modelDefaults: {providerId: "provider", modelId: "project-model", thinkingLevel: "off"}});
    expect(await settings.get({}, context)).toEqual({modelDefaults: {providerId: "provider", modelId: "global-model", thinkingLevel: "high"}});
    expect(await settings.get({projectPath: join(root, "another-project")}, context)).toEqual({
      modelDefaults: {providerId: "provider", modelId: "global-model", thinkingLevel: "high"},
    });
    expect(await readFile(globalFile, "utf8")).toBe(global);
    expect(await readFile(projectFile, "utf8")).toBe(project);
  });

  it("merges per-model reasoning defaults by key without changing the global configuration or files", async () => {
    const global = JSON.stringify({modelThinkingLevels: {"a/model": "high", "b/model": "low"}});
    const project = JSON.stringify({modelThinkingLevels: {"a/model": "off", "c/model": "max"}});
    await writeFile(globalFile, global);
    await writeFile(projectFile, project);

    expect((await settings.get({projectPath}, context)).modelDefaults.modelThinkingLevels).toEqual({"a/model": "off", "b/model": "low", "c/model": "max"});
    expect((await settings.get({}, context)).modelDefaults.modelThinkingLevels).toEqual({"a/model": "high", "b/model": "low"});
    expect(await readFile(globalFile, "utf8")).toBe(global);
    expect(await readFile(projectFile, "utf8")).toBe(project);
  });

  it("does not consult the server working directory's project configuration for a global request", async () => {
    await writeFile(globalFile, JSON.stringify({defaultModel: "global-model"}));
    await writeFile(projectFile, "invalid project JSON");
    vi.spyOn(process, "cwd").mockReturnValue(projectPath);

    expect(await settings.get({}, context)).toEqual({modelDefaults: {modelId: "global-model"}});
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
      await settings.get({projectPath}, context);
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({message: "Unable to load configuration. Check the global and project settings.json files and model defaults."});
    expect(error).not.toHaveProperty("cause");
    expect(JSON.stringify(error)).not.toContain("private");
  });
});
