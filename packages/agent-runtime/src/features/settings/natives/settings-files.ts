import {readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import type {GetConfigurationPayload, GetConfigurationResult} from "@supernova/contracts/services/configuration/procedures";
import {modelDefaults} from "@supernova/agent-runtime/features/settings/lib/model-defaults";
import type {SettingsData} from "@supernova/agent-runtime/features/settings/lib/schema";
import {parseSettings, Settings} from "@supernova/agent-runtime/features/settings/lib/schema";

export const SETTINGS_FILE = "settings.json";
export const PROJECT_SETTINGS_DIR = ".supernova";

/** A file that breaks after it was read keeps its last good content; one broken at its first read throws. */
class SettingsFile {
  private readonly path: string;
  private last: {readonly stamp: string; readonly value: SettingsData} | undefined;
  private reported: string | undefined;

  public constructor(path: string) {
    this.path = path;
  }

  public read(): SettingsData {
    let stamp: string;
    try {
      const stats = statSync(this.path, {bigint: true});
      stamp = `${stats.ino}:${stats.mtimeNs}:${stats.ctimeNs}:${stats.size}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      stamp = "absent";
    }
    if (this.last?.stamp === stamp) return this.last.value;
    try {
      const value = stamp === "absent" ? {} : parseSettings(readFileSync(this.path, "utf8"));
      this.last = {stamp, value};
      this.reported = undefined;
      return value;
    } catch (error) {
      if (!this.last) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (this.reported !== message) console.warn(`[settings] ${this.path}: ${message}. The last good settings stay in use.`);
      this.reported = message;
      return this.last.value;
    }
  }
}

/** Read at every use, so an edit applies without reopening a session. */
export class SettingsFiles {
  private readonly global: SettingsFile;
  private readonly projects = new Map<string, SettingsFile>();

  public constructor(root: string) {
    this.global = new SettingsFile(join(root, SETTINGS_FILE));
    // A global file invalid at start fails the start.
    this.global.read();
  }

  /** Never a project's, not even the server's working directory's. */
  public current(): Settings {
    return Settings.of(this.global.read());
  }

  /** The model defaults a new session starts with, for the settings screen. */
  public modelDefaults(input: GetConfigurationPayload): GetConfigurationResult {
    try {
      return modelDefaults(input.projectPath === undefined ? this.current() : this.for(input.projectPath));
    } catch {
      throw new Error("Unable to load configuration. Check the global and project settings.json files and model defaults.");
    }
  }

  public for(projectPath: string): Settings {
    let project = this.projects.get(projectPath);
    if (!project) {
      project = new SettingsFile(join(projectPath, PROJECT_SETTINGS_DIR, SETTINGS_FILE));
      this.projects.set(projectPath, project);
    }
    return Settings.of(this.global.read(), project.read());
  }
}
