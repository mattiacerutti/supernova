import {readFileSync} from "node:fs";
import {join} from "node:path";
import type {Extension as PiExtension, LoadExtensionsResult, ToolDefinition} from "@earendil-works/pi-coding-agent";
import {defineExtension} from "@earendil-works/pi-durable";
import type {TSchema} from "typebox";
import type {Providers} from "@supernova/engine/features/providers/contract";
import {extensionContext} from "@supernova/engine/features/extensions/lib/bridge/context";
import type {Emit, Handler} from "@supernova/engine/features/extensions/lib/bridge/events";
import {DELIVERED_EVENTS, eventHooks} from "@supernova/engine/features/extensions/lib/bridge/events";
import type {SessionExtension} from "@supernova/engine/features/chat/contract";
import {fromToolDefinition} from "@supernova/engine/features/extensions/lib/bridge/tool-definition";

const UNSUPPORTED_REGISTRATIONS = ["commands", "shortcuts", "flags", "messageRenderers"] as const;
const REGISTRATION_LABELS: Record<(typeof UNSUPPORTED_REGISTRATIONS)[number], string> = {
  commands: "Commands",
  shortcuts: "Shortcuts",
  flags: "Flags",
  messageRenderers: "Renderers",
};

interface BridgeInput {
  readonly cwd: string;
  readonly providers: Providers;
}

function handlerContext(input: BridgeInput) {
  return extensionContext({cwd: input.cwd, model: undefined, providers: input.providers, signal: undefined, thinkingLevel: undefined});
}

function emitter(handlers: ReadonlyMap<string, readonly Handler[]>, input: BridgeInput): Emit {
  return async (event, fields) => {
    const results: unknown[] = [];
    for (const handler of handlers.get(event) ?? []) results.push(await handler({type: event, ...fields}, handlerContext(input)));
    return results;
  };
}

export interface ExtensionDiagnostic {
  readonly extensionPath: string;
  readonly extensionName?: string;
  readonly message: string;
}

function packageName(extension: PiExtension): string | undefined {
  const {origin, baseDir} = extension.sourceInfo;
  if (origin !== "package" || !baseDir) return undefined;
  try {
    const manifest = JSON.parse(readFileSync(join(baseDir, "package.json"), "utf8"));
    return typeof manifest?.name === "string" && manifest.name.trim() ? manifest.name : undefined;
  } catch {
    // Display metadata must not prevent an otherwise usable extension from loading.
    return undefined;
  }
}

function bridgeExtension(source: PiExtension, input: BridgeInput, report: (diagnostic: ExtensionDiagnostic) => void): SessionExtension {
  const {providers} = input;
  const handlers = source.handlers as Map<string, Handler[]>;
  for (const event of handlers.keys()) {
    if (!DELIVERED_EVENTS.has(event)) report({extensionPath: source.path, message: `Event not delivered: ${event}`});
  }
  for (const registration of UNSUPPORTED_REGISTRATIONS) {
    const registered = source[registration] as Map<string, unknown> | undefined;
    if (registered && registered.size > 0) report({extensionPath: source.path, message: `${REGISTRATION_LABELS[registration]} not shown: ${[...registered.keys()].join(", ")}`});
  }

  const tools = [...source.tools.values()]
    .filter(({definition: {exposure, defaultActive}}) => exposure !== "hidden" && (defaultActive !== false || exposure === "codemode" || exposure === "deferred"))
    .map(({definition}) => fromToolDefinition(definition as ToolDefinition<TSchema, unknown>, providers));

  const hooks = eventHooks(new Set(handlers.keys()), emitter(handlers, input));
  return defineExtension({name: `extension:${source.path}`, hooks, tools});
}

export interface BridgedExtensions {
  readonly extensions: readonly SessionExtension[];
  readonly start: () => Promise<void>;
  readonly stop: (reason: "quit" | "reload") => Promise<void>;
}

export function bridgeExtensions(input: {
  readonly cwd: string;
  readonly loaded: LoadExtensionsResult;
  readonly providers: Providers;
  readonly report: (diagnostic: ExtensionDiagnostic) => void;
}): BridgedExtensions {
  const names = new Map(input.loaded.extensions.map((extension) => [extension.path, packageName(extension)]));
  const report = (notice: ExtensionDiagnostic) => {
    const extensionName = names.get(notice.extensionPath);
    input.report(extensionName ? {...notice, extensionName} : notice);
  };
  const extensions = input.loaded.extensions.map((extension) => bridgeExtension(extension, input, report));
  const lifecycle = (event: "session_start" | "session_shutdown", fields: Record<string, unknown>) => async () => {
    for (const extension of input.loaded.extensions) {
      try {
        await emitter(extension.handlers as Map<string, Handler[]>, input)(event, fields);
      } catch (error) {
        report({extensionPath: extension.path, message: `${event} failed: ${(error instanceof Error ? error.message : String(error)).replace(/ in Supernova\.?$/, "")}`});
      }
    }
  };
  return {
    extensions,
    start: lifecycle("session_start", {reason: "startup"}),
    stop: (reason) => lifecycle("session_shutdown", {reason})(),
  };
}
