import type {Models, ModelsSimpleStreamOptions} from "@earendil-works/pi-ai";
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
      return {
        transport: source.transport,
        timeoutMs: provider.timeoutMs ?? (idle === 0 ? DISABLED_TIMEOUT_MS : idle),
        maxRetryDelayMs: provider.maxRetryDelayMs,
        ...(provider.maxRetries === undefined ? {} : {maxRetries: provider.maxRetries}),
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

function requestOptions(settings: Settings): ModelsSimpleStreamOptions {
  const budgets = settings.thinkingBudgets;
  const websocketConnectTimeoutMs = settings.websocketConnectTimeoutMs;
  return {
    // TODO(pi-durable): move to `HarnessSettings.stream` once `ConversationStreamOptions` carries these.
    ...(budgets === undefined ? {} : {thinkingBudgets: budgets}),
    ...(websocketConnectTimeoutMs === undefined ? {} : {websocketConnectTimeoutMs}),
  };
}

export function engineModels(input: {readonly models: Models; readonly settings: () => Settings}): Models {
  const {models, settings} = input;
  return new Proxy(models, {
    get(target, property, receiver) {
      if (property === "streamSimple" || property === "completeSimple") {
        const call = Reflect.get(target, property, receiver) as Models["streamSimple"];
        return (model: Parameters<Models["streamSimple"]>[0], context: Parameters<Models["streamSimple"]>[1], options?: ModelsSimpleStreamOptions) =>
          call.call(target, model, context, {...requestOptions(settings()), ...options});
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
