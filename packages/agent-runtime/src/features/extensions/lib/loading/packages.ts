// The only code that imports `@earendil-works/pi-coding-agent`. How to remove Pi extensions when Chord plugins land:
// docs/internal/agent-runtime.md#pis-libraries.
import {existsSync, readFileSync} from "node:fs";
import {join} from "node:path";
import type {LoadExtensionsResult} from "@earendil-works/pi-coding-agent";
import {DefaultPackageManager, DefaultResourceLoader, SettingsManager} from "@earendil-works/pi-coding-agent";
import type {ProviderLayer} from "@supernova/agent-runtime/features/providers/contract";
import {extensionProvider} from "@supernova/agent-runtime/features/extensions/lib/loading/providers";
import {PROJECT_SETTINGS_DIR, SETTINGS_FILE} from "@supernova/agent-runtime/features/settings/contract";

/** Pi's package manager installs into its "agent directory"; this is ours. */
const PACKAGES_DIR = "extensions";

/** Never the server's working directory's project settings. */
function piSettings(root: string, projectPath: string | undefined): SettingsManager {
  const files = {global: join(root, SETTINGS_FILE), project: projectPath === undefined ? undefined : join(projectPath, PROJECT_SETTINGS_DIR, SETTINGS_FILE)};
  // Pi's `SettingsStorage`, which its package does not export.
  const storage: Parameters<typeof SettingsManager.fromStorage>[0] = {
    withLock: (scope, fn) => {
      const path = files[scope];
      // Pi writes back only what changed; Supernova keeps these files the user's.
      fn(path !== undefined && existsSync(path) ? readFileSync(path, "utf8") : undefined);
    },
  };
  const settings = SettingsManager.fromStorage(storage, {projectTrusted: projectPath !== undefined});
  const errors = settings.drainErrors();
  if (errors.length > 0) throw new Error(`Could not load ${errors.map(({scope}) => scope).join(" and ")} settings.json for extensions.`);
  return settings;
}

export interface ExtensionsSetup {
  readonly root: string;
  readonly registerProvider: (providerId: string, layer: ProviderLayer) => void;
}

/** Only extensions: Pi packages' skills, prompts and themes are not loaded. */
export async function loadPiExtensions(setup: ExtensionsSetup, projectPath: string, options?: {readonly fresh?: boolean}): Promise<LoadExtensionsResult> {
  const agentDir = join(setup.root, PACKAGES_DIR);
  const loader = new DefaultResourceLoader({
    cwd: projectPath,
    agentDir,
    settingsManager: piSettings(setup.root, projectPath),
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "",
    appendSystemPrompt: [],
  });
  await loader.reload();
  // Pi keeps extension modules in a process-wide cache that only a loader's second reload clears: after an update, the
  // second one reads the files again.
  if (options?.fresh) await loader.reload();
  const result = loader.getExtensions();
  for (const {name, config, extensionPath} of result.runtime.pendingProviderRegistrations) {
    try {
      setup.registerProvider(name, extensionProvider(name, config));
    } catch (error) {
      result.errors.push({path: extensionPath, error: `Provider ${name}: ${error instanceof Error ? error.message : String(error)}`});
    }
  }
  result.runtime.pendingProviderRegistrations = [];
  return result;
}

/** As `pi update --extensions`: project packages are not touched. */
export async function updatePiPackages(root: string): Promise<void> {
  const agentDir = join(root, PACKAGES_DIR);
  await new DefaultPackageManager({cwd: root, agentDir, settingsManager: piSettings(root, undefined)}).update();
}
