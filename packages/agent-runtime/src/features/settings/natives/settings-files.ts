// Key names and defaults from Pi's packages/coding-agent/src/core/settings-manager.ts and settings-defaults.ts at
// v1.5.1 (dd30101cf), MIT; only the keys Supernova reads.
import {readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import type {ModelThinkingLevel, ThinkingBudgets, Transport} from "@earendil-works/pi-ai";
import {StringEnum} from "@earendil-works/pi-ai";
import {ModelThinkingLevelSchema} from "@earendil-works/pi-ai/providers/model-schema";
import type {Static} from "@earendil-works/pi-schema";
import {bool, compile, int, map, num, obj, opt, str, union} from "@earendil-works/pi-schema";
import {stripBom, stripJsonComments} from "@supernova/agent-runtime/lib/json-text";

export const SETTINGS_FILE = "settings.json";
export const PROJECT_SETTINGS_DIR = ".supernova";

const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;
const DEFAULTS = {
  transport: "auto",
  steeringMode: "one-at-a-time",
  followUpMode: "one-at-a-time",
  compaction: {enabled: true, reserveTokens: 16384, keepRecentTokens: 20000},
  retry: {enabled: true, maxRetries: 3, baseDelayMs: 2000, maxAgentDelayMs: 60000, provider: {maxRetryDelayMs: 60000}},
  imageAutoResize: true,
} as const;

const QUEUE_MODES = ["all", "one-at-a-time"] as const;
const TRANSPORTS = ["sse", "websocket", "websocket-cached", "auto"] as const;
const count = (minimum: number) => opt(int({minimum}));
/** A string ("disabled", or a number) is checked by `parseTimeout`. */
const timeout = opt(union([num({minimum: 0}), str()]));

/** Open, its groups too: the keys Supernova reads are checked, Pi's others (`packages`, `images.blockImages`) ignored. */
const group = <P extends Parameters<typeof obj>[0]>(properties: P) => opt(obj(properties, {open: true}));
const SettingsSchema = obj(
  {
    defaultProvider: opt(str({minLength: 1})),
    defaultModel: opt(str({minLength: 1})),
    defaultThinkingLevel: opt(ModelThinkingLevelSchema),
    modelThinkingLevels: opt(map(ModelThinkingLevelSchema)),
    thinkingBudgets: group({minimal: count(0), low: count(0), medium: count(0), high: count(0)}),
    transport: opt(StringEnum(TRANSPORTS)),
    steeringMode: opt(StringEnum(QUEUE_MODES)),
    followUpMode: opt(StringEnum(QUEUE_MODES)),
    compaction: group({enabled: opt(bool()), reserveTokens: count(1), keepRecentTokens: count(1)}),
    retry: group({
      enabled: opt(bool()),
      maxRetries: count(0),
      baseDelayMs: count(0),
      maxAgentDelayMs: count(0),
      provider: group({timeoutMs: count(1), maxRetries: count(0), maxRetryDelayMs: count(0)}),
    }),
    httpProxy: opt(str()),
    httpIdleTimeoutMs: timeout,
    websocketConnectTimeoutMs: timeout,
    shellPath: opt(str()),
    shellCommandPrefix: opt(str()),
    images: group({autoResize: opt(bool())}),
  },
  {open: true}
);
const validator = compile(SettingsSchema);

export type SettingsData = Static<typeof SettingsSchema>;

/** Key by key inside nested groups too: a project setting one compaction key keeps the global others. */
function merge(global: SettingsData, project: SettingsData): SettingsData {
  return {
    ...global,
    ...project,
    modelThinkingLevels: {...global.modelThinkingLevels, ...project.modelThinkingLevels},
    thinkingBudgets: {...global.thinkingBudgets, ...project.thinkingBudgets},
    compaction: {...global.compaction, ...project.compaction},
    retry: {...global.retry, ...project.retry, provider: {...global.retry?.provider, ...project.retry?.provider}},
    images: {...global.images, ...project.images},
  };
}

/** Pi's `parseHttpIdleTimeoutMs`: a non-negative number of milliseconds, or "disabled" (0). */
function parseTimeout(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.toLowerCase() === "disabled") return 0;
    if (trimmed.length === 0) return undefined;
    return parseTimeout(Number(trimmed), name);
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  throw new Error(`Invalid ${name} setting: ${String(value)}`);
}

function parseSettings(content: string): SettingsData {
  if (!content.trim()) return {};
  const value: unknown = JSON.parse(stripJsonComments(stripBom(content)));
  if (!validator.check(value)) {
    const errors = validator.errors(value).map((error) => `${error.path.replace(/^\//, "").replaceAll("/", ".") || "settings"}: ${error.message}`);
    throw new Error(`Invalid settings: ${errors.join("; ")}`);
  }
  return value;
}

export class Settings {
  public readonly data: SettingsData;

  public constructor(data: SettingsData) {
    this.data = data;
  }

  public static of(global: SettingsData, project: SettingsData = {}): Settings {
    return new Settings(merge(global, project));
  }

  public get defaultProvider(): string | undefined {
    return this.data.defaultProvider;
  }

  public get defaultModel(): string | undefined {
    return this.data.defaultModel;
  }

  public get defaultThinkingLevel(): ModelThinkingLevel | undefined {
    return this.data.defaultThinkingLevel;
  }

  public get modelThinkingLevels(): Readonly<Record<string, ModelThinkingLevel>> {
    return {...this.data.modelThinkingLevels};
  }

  public get thinkingBudgets(): ThinkingBudgets | undefined {
    const budgets = this.data.thinkingBudgets;
    return budgets && Object.keys(budgets).length > 0 ? budgets : undefined;
  }

  public get transport(): Transport {
    return this.data.transport ?? DEFAULTS.transport;
  }

  public get steeringMode(): (typeof QUEUE_MODES)[number] {
    return this.data.steeringMode ?? DEFAULTS.steeringMode;
  }

  public get followUpMode(): (typeof QUEUE_MODES)[number] {
    return this.data.followUpMode ?? DEFAULTS.followUpMode;
  }

  public get compactionEnabled(): boolean {
    return this.data.compaction?.enabled ?? DEFAULTS.compaction.enabled;
  }

  public get compactionReserveTokens(): number {
    return this.data.compaction?.reserveTokens ?? DEFAULTS.compaction.reserveTokens;
  }

  public get compactionKeepRecentTokens(): number {
    return this.data.compaction?.keepRecentTokens ?? DEFAULTS.compaction.keepRecentTokens;
  }

  public get retry(): {enabled: boolean; maxRetries: number; baseDelayMs: number; maxAgentDelayMs: number} {
    const retry = this.data.retry;
    return {
      enabled: retry?.enabled ?? DEFAULTS.retry.enabled,
      maxRetries: retry?.maxRetries ?? DEFAULTS.retry.maxRetries,
      baseDelayMs: retry?.baseDelayMs ?? DEFAULTS.retry.baseDelayMs,
      maxAgentDelayMs: retry?.maxAgentDelayMs ?? DEFAULTS.retry.maxAgentDelayMs,
    };
  }

  public get providerRetry(): {timeoutMs?: number; maxRetries?: number; maxRetryDelayMs: number} {
    const provider = this.data.retry?.provider;
    return {
      ...(provider?.timeoutMs === undefined ? {} : {timeoutMs: provider.timeoutMs}),
      ...(provider?.maxRetries === undefined ? {} : {maxRetries: provider.maxRetries}),
      maxRetryDelayMs: provider?.maxRetryDelayMs ?? DEFAULTS.retry.provider.maxRetryDelayMs,
    };
  }

  public get httpProxy(): string | undefined {
    return this.data.httpProxy;
  }

  public get httpIdleTimeoutMs(): number {
    return parseTimeout(this.data.httpIdleTimeoutMs, "httpIdleTimeoutMs") ?? DEFAULT_HTTP_IDLE_TIMEOUT_MS;
  }

  public get websocketConnectTimeoutMs(): number | undefined {
    return parseTimeout(this.data.websocketConnectTimeoutMs, "websocketConnectTimeoutMs");
  }

  public get shellPath(): string | undefined {
    return this.data.shellPath || undefined;
  }

  public get shellCommandPrefix(): string | undefined {
    return this.data.shellCommandPrefix;
  }

  public get imageAutoResize(): boolean {
    return this.data.images?.autoResize ?? DEFAULTS.imageAutoResize;
  }
}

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

  public for(projectPath: string): Settings {
    let project = this.projects.get(projectPath);
    if (!project) {
      project = new SettingsFile(join(projectPath, PROJECT_SETTINGS_DIR, SETTINGS_FILE));
      this.projects.set(projectPath, project);
    }
    return Settings.of(this.global.read(), project.read());
  }
}
