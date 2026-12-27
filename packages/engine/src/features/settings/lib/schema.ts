// settings.json's keys and defaults, borrowed from Pi's (packages/coding-agent/src/core/settings-manager.ts and
// settings-defaults.ts at v1.12.0). Ours to change: docs/settings.md is the reference.
import {StringEnum} from "@earendil-works/pi-ai";
import {ModelThinkingLevelSchema} from "@earendil-works/pi-ai/providers/model-schema";
import type {Static} from "@earendil-works/pi-schema";
import {bool, compile, int, map, num, obj, opt, str, union} from "@earendil-works/pi-schema";
import {stripBom, stripJsonComments} from "@supernova/engine/lib/json-text";

const QUEUE_MODES = ["all", "one-at-a-time"] as const;
const TRANSPORTS = ["sse", "websocket", "websocket-cached", "auto"] as const;
const count = (minimum: number) => opt(int({minimum}));
/** A string ("disabled", or a number) is checked when read. */
const timeout = opt(union([num({minimum: 0}), str()]));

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
    codemode: opt(bool()),
    shellPath: opt(str()),
    shellCommandPrefix: opt(str()),
    images: group({autoResize: opt(bool())}),
  },
  {open: true}
);
const validator = compile(SettingsSchema);

export type SettingsData = Static<typeof SettingsSchema>;

export function parseSettings(content: string): SettingsData {
  if (!content.trim()) return {};
  const value: unknown = JSON.parse(stripJsonComments(stripBom(content)));
  if (!validator.check(value)) {
    const errors = validator.errors(value).map((error) => `${error.path.replace(/^\//, "").replaceAll("/", ".") || "settings"}: ${error.message}`);
    throw new Error(`Invalid settings: ${errors.join("; ")}`);
  }
  return value;
}
