import type {HarnessSettings} from "@earendil-works/pi-durable";
import type {Settings} from "@supernova/agent-runtime/features/settings/contract";

/** The SDKs treat a timeout of 0 as "time out at once"; `settings.json` means "disabled". */
const DISABLED_TIMEOUT_MS = 2_147_483_647;

/** Getters read `settings()` on every use, so a settings change applies to the next request. */
export function engineSettings(settings: () => Settings): HarnessSettings {
  return {
    get stream() {
      const source = settings();
      const provider = source.providerRetry;
      const idle = source.httpIdleTimeoutMs;
      const budgets = source.thinkingBudgets;
      const websocketConnectTimeoutMs = source.websocketConnectTimeoutMs;
      return {
        transport: source.transport,
        timeoutMs: provider.timeoutMs ?? (idle === 0 ? DISABLED_TIMEOUT_MS : idle),
        maxRetryDelayMs: provider.maxRetryDelayMs,
        ...(provider.maxRetries === undefined ? {} : {maxRetries: provider.maxRetries}),
        ...(budgets === undefined ? {} : {thinkingBudgets: budgets}),
        ...(websocketConnectTimeoutMs === undefined ? {} : {websocketConnectTimeoutMs}),
      };
    },
    get retry() {
      return settings().retry;
    },
    get compaction() {
      const source = settings();
      return {
        enabled: source.compactionEnabled,
        reserveTokens: source.compactionReserveTokens,
        keepRecentTokens: source.compactionKeepRecentTokens,
        // TODO(pi-durable): off until the timeline can show a compaction overlapping a streaming answer.
        backgroundTokens: 0,
      };
    },
    get steeringMode() {
      return settings().steeringMode;
    },
    get followUpMode() {
      return settings().followUpMode;
    },
  };
}
