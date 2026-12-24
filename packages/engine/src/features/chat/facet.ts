import type {Facet} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {allow, constant, defineFacet, deny} from "@earendil-works/chord";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {SessionReport} from "@supernova/contracts/services/catalog/procedures";
import {SessionReportsService} from "@supernova/contracts/services/catalog/services";
import type {ChatContextUsage} from "@supernova/contracts/services/chat/schemas";
import {PromptFilesNative} from "@supernova/engine/features/workspace/contract";
import {chatDocument, contextKey} from "@supernova/engine/features/chat/lib/transcript/document";
import {ChatNative, ChatRuntimeNative, ChatState, SessionStoreNative} from "@supernova/engine/features/chat/contract";
import {PiExtensionsNative} from "@supernova/engine/features/extensions/contract";
import {ProvidersNative} from "@supernova/engine/features/providers/contract";
import {SessionInfo} from "@supernova/engine/features/catalog/contract";
import {SettingsNative} from "@supernova/engine/features/settings/contract";
import {Chat} from "@supernova/engine/features/chat/natives/chat";
import type {Transcript, TranscriptFrame} from "@supernova/engine/features/chat/natives/transcript";
import {action, method} from "@supernova/engine/lib/chord/methods";
import {nativeOf, serveNative} from "@supernova/engine/lib/chord/natives";
import {derivedState} from "@supernova/engine/lib/chord/state";

interface ContextRead {
  readonly key: string;
  readonly contextUsage: ChatContextUsage;
}

async function readContext(transcript: Transcript, frame: Pick<TranscriptFrame, "state" | "view">, context: Context): Promise<ContextRead> {
  return {key: contextKey(frame), contextUsage: await transcript.contextUsage(frame.state.conversation, frame.view, context)};
}

export const chatFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveNative(host, ChatNative);

  host.serve(ChatState, (_params, self) => {
    const info = self.get(SessionInfo, {});
    const promptFiles = nativeOf(self, PromptFilesNative);
    const runtime = nativeOf(self, ChatRuntimeNative);
    const providers = nativeOf(self, ProvidersNative);
    const settings = nativeOf(self, SettingsNative);
    const piExtensions = nativeOf(self, PiExtensionsNative);
    const store = nativeOf(self, SessionStoreNative);
    const status = self.get(SessionReportsService, {});
    // Async: a reference the host's close ended rejects instead of throwing.
    const report = async (value: SessionReport, context: Context) => {
      await status.report!(value, context);
    };

    const prompt = self.open(
      (context) =>
        promptFiles().watch(info.record.value.worktree?.path ?? info.record.value.projectPath, {
          warn: (message) => void report({kind: "notice", notice: {level: "warning", message}}, context).catch(() => undefined),
        }),
      (held) => held.close()
    );
    const chat = self.open(
      (context) =>
        Chat.open(
          {...runtime(), prompt: prompt.value, models: providers().models, settings: settings(), piExtensions: piExtensions(), record: info.record.value, store: store()},
          {report: (value) => report(value, context)},
          context
        ),
      (opened, _reason, context) => opened.close(context)
    );
    self.contribute(ChatNative, chat);

    // Read before the follow attaches, so the first document already holds its context usage.
    const initial = self.open(
      async (context) => readContext(chat.value.transcript, await chat.value.transcript.currentFrame(context), context),
      () => undefined
    );
    const context = self.writable<ContextRead | undefined>(undefined);

    const frame = self.follow((observer, attaching) => chat.value.transcript.follow(observer, attaching));

    const document = derivedState(self, [frame, context], ([value, read]) => {
      const {contextUsage} = read ?? initial.value;
      return chatDocument({record: info.record.value, ...value, contextUsage});
    });

    self.on(frame, async ({value}, ctx) => {
      const {key} = context.value ?? initial.value;
      if (key !== contextKey(value)) context.set(await readContext(chat.value.transcript, value, ctx));
    });

    self.on(frame, async ({value}) => {
      await chat.value.updateActivity(value);
    });

    return {document};
  });

  host.serve(
    ChatService,
    (_params, _principal, _admitted, self) => {
      const store = self.get(ChatState, {});
      const chat = nativeOf(self, ChatNative);

      return {
        document: () => store.document,
        sendMessage: method((input, ctx) => chat().sendMessage(input, ctx)),
        abort: action((ctx) => chat().abort(ctx)),
        loadHistory: method((input, ctx) => chat().loadHistory(input, ctx)),
        compact: method((input, ctx) => chat().compact(input, ctx)),
        undo: action((ctx) => chat().undo(ctx)),
        redo: action((ctx) => chat().redo(ctx)),
        revertToMessage: method((input, ctx) => chat().revertToMessage(input, ctx)),
        historyUntil: method(({turnId}, ctx) => chat().historyUntil(turnId, ctx)),
        importHistory: method((seed, ctx) => chat().importHistory(seed, ctx)),
        reloadExtensions: action(() => chat().reloadExtensions()),
      };
    },
    {
      admit: (_params, principal) =>
        constant(principal.kind === "owner" || principal.kind === "server" ? allow({granted: [principal.kind]}) : deny("Only the owner may use a session's chat.")),
    }
  );
});
