import type {ModelThinkingLevel, ThinkingBudgets, Transport} from "@earendil-works/pi-ai";
import type {SettingsData} from "@supernova/engine/features/settings/lib/schema";
const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;
const DEFAULTS = {
  transport: "auto",
  steeringMode: "one-at-a-time",
  followUpMode: "one-at-a-time",
  compaction: {enabled: true, reserveTokens: 16384, keepRecentTokens: 20000},
  retry: {enabled: true, maxRetries: 3, baseDelayMs: 2000, maxAgentDelayMs: 60000, provider: {maxRetryDelayMs: 60000}},
  imageAutoResize: true,
} as const;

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

/** A non-negative number of milliseconds, or "disabled" (0). */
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

  public get steeringMode(): NonNullable<SettingsData["steeringMode"]> {
    return this.data.steeringMode ?? DEFAULTS.steeringMode;
  }

  public get followUpMode(): NonNullable<SettingsData["followUpMode"]> {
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

  public get codemode(): boolean {
    return this.data.codemode ?? true;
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
