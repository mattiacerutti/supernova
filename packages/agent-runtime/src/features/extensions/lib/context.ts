import type {Model} from "@earendil-works/pi-ai";
import type {ExtensionContext, ExtensionUIContext} from "@earendil-works/pi-coding-agent";
import type {ModelRuntime} from "@supernova/agent-runtime/features/providers/contract";

/** Pi's print-mode `noOpUIContext`: dialogs answer "no", drawing is a no-op. `theme` has no stand-in and throws. */
export const headlessUi: ExtensionUIContext = {
  select: async () => undefined,
  confirm: async () => false,
  input: async () => undefined,
  notify: () => {},
  onTerminalInput: () => () => {},
  setStatus: () => {},
  setWorkingMessage: () => {},
  setWorkingVisible: () => {},
  setWorkingIndicator: () => {},
  setHiddenThinkingLabel: () => {},
  setWidget: () => {},
  setFooter: () => {},
  setHeader: () => {},
  setTitle: () => {},
  custom: async () => undefined as never,
  pasteToEditor: () => {},
  setEditorText: () => {},
  getEditorText: () => "",
  editor: async () => undefined,
  addAutocompleteProvider: () => {},
  setEditorComponent: () => {},
  getEditorComponent: () => undefined,
  get theme(): ExtensionUIContext["theme"] {
    throw new Error("ctx.ui.theme is not available in Supernova: there is no terminal theme.");
  },
  getAllThemes: () => [],
  getTheme: () => undefined,
  setTheme: () => ({success: false, error: "UI not available"}),
  getToolsExpanded: () => false,
  setToolsExpanded: () => {},
};

/** No registration: extensions register providers with `pi.registerProvider` at load. */
function modelRegistry(runtime: ModelRuntime): ExtensionContext["modelRegistry"] {
  const unavailable = (member: string) => (): never => {
    throw new Error(`ctx.modelRegistry.${member} is not available in Supernova.`);
  };
  const registry = {
    refresh: (options?: Parameters<ModelRuntime["refresh"]>[0]) => runtime.refresh(options),
    getError: () => runtime.getError(),
    getAll: () => [...runtime.getModels()],
    getAvailable: () => [...runtime.getAvailableSnapshot()],
    find: (provider: string, modelId: string) => runtime.getModel(provider, modelId),
    findOfType: (type: Parameters<ModelRuntime["getModelOfType"]>[0], provider: string, modelId: string) => runtime.getModelOfType(type, provider, modelId),
    hasConfiguredAuth: (model: Model<never>) => runtime.getProviderAuthStatus(model.provider).configured,
    getApiKeyAndHeaders: async (model: Model<never>) => {
      try {
        const resolution = await runtime.getAuth(model);
        if (!resolution) return {ok: false as const, error: `No API key found for "${model.provider}"`};
        return {
          ok: true as const,
          apiKey: resolution.auth.apiKey,
          headers: resolution.auth.headers,
          ...(resolution.auth.baseUrl ? {baseUrl: resolution.auth.baseUrl} : {}),
          env: resolution.env,
        };
      } catch (error) {
        return {ok: false as const, error: error instanceof Error ? error.message : String(error)};
      }
    },
    getProviderAuthStatus: (provider: string) => runtime.getProviderAuthStatus(provider),
    getProvider: (provider: string) => runtime.getProvider(provider),
    stream: runtime.stream.bind(runtime),
    streamSimple: runtime.streamSimple.bind(runtime),
    complete: runtime.complete.bind(runtime),
    getModelsOfType: runtime.getModelsOfType.bind(runtime),
    getAvailableOfType: runtime.getAvailableOfType.bind(runtime),
    getModelOfType: runtime.getModelOfType.bind(runtime),
    classify: runtime.classify.bind(runtime),
    generateImages: runtime.generateImages.bind(runtime),
    getProviderDisplayName: (provider: string) => runtime.getProvider(provider)?.name ?? provider,
    getProviderAuth: (provider: string) => runtime.getAuth(provider),
    getApiKeyForProvider: async (provider: string) => (await runtime.getAuth(provider).catch(() => undefined))?.auth.apiKey,
    isUsingOAuth: () => false,
    registerProvider: unavailable("registerProvider"),
    unregisterProvider: unavailable("unregisterProvider"),
    registerVirtualModel: unavailable("registerVirtualModel"),
    unregisterVirtualModel: unavailable("unregisterVirtualModel"),
    getRegisteredProviderConfig: () => undefined,
    getRegisteredNativeProvider: () => undefined,
    getRegisteredProviderIds: () => [],
  };
  return registry as unknown as ExtensionContext["modelRegistry"];
}

export interface ExtensionContextInput {
  readonly cwd: string;
  readonly modelRuntime: ModelRuntime;
  readonly model: Model<never> | undefined;
  readonly thinkingLevel: ExtensionContext["thinkingLevel"];
  readonly signal: AbortSignal | undefined;
}

/** Members the engine has no equivalent for (`sessionManager`, agent control) throw by name. */
export function extensionContext(input: ExtensionContextInput): ExtensionContext {
  const unavailable = (member: string) => (): never => {
    throw new Error(`ctx.${member} is not available in Supernova.`);
  };
  return {
    ui: headlessUi,
    mode: "print",
    hasUI: false,
    cwd: input.cwd,
    get sessionManager(): ExtensionContext["sessionManager"] {
      return unavailable("sessionManager")();
    },
    modelRegistry: modelRegistry(input.modelRuntime),
    model: input.model,
    scopedModels: [],
    thinkingLevel: input.thinkingLevel,
    isIdle: () => input.signal === undefined,
    isProjectTrusted: () => true,
    signal: input.signal,
    abort: unavailable("abort"),
    hasPendingMessages: () => false,
    shutdown: unavailable("shutdown"),
    getContextUsage: () => undefined,
    compact: unavailable("compact"),
    getSystemPrompt: unavailable("getSystemPrompt"),
  };
}
