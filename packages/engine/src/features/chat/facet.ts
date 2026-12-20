import type {Facet} from "@earendil-works/chord";
import {allow, broken, constant, defineFacet, deny} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {withoutAbortSignal} from "@earendil-works/chord/context";
import type {ConversationId, ConversationView} from "@earendil-works/pi-durable";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {ChatService, InboxService, SessionService} from "@supernova/contracts/services/chat/services";
import {SessionReportsService} from "@supernova/contracts/services/catalog/services";
import type {ChatContextUsage} from "@supernova/contracts/services/chat/schemas";
import {PromptFilesNative} from "@supernova/engine/features/workspace/contract";
import type {Navigation} from "@supernova/engine/features/chat/lib/navigation/turns";
import {StaleConversation} from "@supernova/engine/features/chat/lib/active-work";
import {PAGE_TURNS, turnsThrough} from "@supernova/engine/features/chat/lib/transcript/history-pages";
import type {SessionState} from "@supernova/engine/features/chat/persistence/state";
import {chatDocument} from "@supernova/engine/features/chat/lib/transcript/document";
import {ChatRuntimeNative, FollowedChat, SessionNative, SessionRuntime, SessionStoreNative} from "@supernova/engine/features/chat/contract";
import {PiExtensionsNative} from "@supernova/engine/features/extensions/contract";
import {ProvidersNative} from "@supernova/engine/features/providers/contract";
import {SessionInfo} from "@supernova/engine/features/catalog/contract";
import {SettingsNative} from "@supernova/engine/features/settings/contract";
import {Session} from "@supernova/engine/features/chat/natives/session";
import type {RedoPage} from "@supernova/engine/features/chat/natives/transcript";
import {action, method} from "@supernova/engine/lib/chord/methods";
import {nativeOf, serveNative} from "@supernova/engine/lib/chord/natives";
import {forbidden} from "@supernova/engine/lib/chord/principals";
import {derivedState} from "@supernova/engine/lib/chord/state";

interface ContextRead {
  readonly through: number | undefined;
  readonly agent: unknown;
  readonly usage: ChatContextUsage;
}

export const chatFacet: Facet<RuntimePrincipal> = defineFacet<RuntimePrincipal>((host) => {
  serveNative(host, SessionNative);

  host.serve(SessionRuntime, (_params, self) => {
    const info = self.get(SessionInfo, {});
    const promptFiles = nativeOf(self, PromptFilesNative);
    const runtime = nativeOf(self, ChatRuntimeNative);
    const providers = nativeOf(self, ProvidersNative);
    const settings = nativeOf(self, SettingsNative);
    const piExtensions = nativeOf(self, PiExtensionsNative);
    const store = nativeOf(self, SessionStoreNative);
    const status = self.get(SessionReportsService, {});

    const session = self.open(
      (context) =>
        Session.open(
          {...runtime(), promptFiles: promptFiles(), models: providers().models, settings: settings(), piExtensions: piExtensions(), record: info.record.value, store: store()},
          {
            // Async: a reference the host's close ended rejects instead of throwing.
            report: async (report) => {
              await status.report!(report, context);
            },
          },
          context
        ),
      (opened, _reason, context) => opened.close(context)
    );
    self.contribute(SessionNative, session);
    const sessionState = self.follow<SessionState>((observer, ctx) => session.value.file.observeState(observer, ctx));
    // The first value also repairs a catalog left behind by a crash. Chord serializes and retries reports.
    let reported: number | undefined;
    self.on(sessionState, async ({value}, ctx) => {
      if ((reported ?? info.record.value.conversation) === value.conversation) return;
      await status.report!({kind: "conversation", conversation: value.conversation}, ctx);
      reported = value.conversation;
    });
    return {sessionState};
  });

  host.serve(SessionService, (_params, principal, self) => {
    if (principal.kind !== "server") throw forbidden("Only the server may manage a session.");
    self.get(SessionRuntime, {});
    const session = nativeOf(self, SessionNative);
    return {
      history: method(({turnId}, ctx) => session().file.history(turnId, ctx)),
      seed: method((seed, ctx) => session().file.seed(seed, ctx)),
      reloadExtensions: action(() => session().reloadExtensions()),
    };
  });

  host.serve(FollowedChat, ({conversationId}, self) => {
    const {sessionState} = self.get(SessionRuntime, {});
    const session = nativeOf(self, SessionNative);
    const transcript = self.open(
      async (ctx) => {
        const id = conversationId as ConversationId;
        if (sessionState.value.conversation !== id && !(await session().file.isSubagent(id, ctx))) throw broken(new StaleConversation());
        return session().file.transcript(id);
      },
      () => undefined
    );
    const redo = self.writable<RedoPage>({undone: []});
    const context = self.writable<ContextRead | undefined>(undefined);
    const page = self.writable(0);
    const through = (view: ConversationView) => view.entries.at(-1)?.id ?? view.before;
    const readContext = async (view: ConversationView, ctx: Context) => {
      context.set({through: through(view), agent: view.docs["pi.agent"], usage: await transcript.value.contextUsage(view, ctx)});
    };

    const raw = self.follow<number, ConversationView>(page, async (_, observer, ctx) => {
      const reading = await transcript.value.follow(observer, ctx);
      try {
        if (!context.value) {
          redo.set(await transcript.value.redoPage(sessionState.value, ctx));
          await readContext(reading.value, ctx);
        }
        return reading;
      } catch (error) {
        reading.detach();
        throw error;
      }
    });
    self.on(raw, async ({value}, ctx) => {
      // Rebase the Durable window once a page. Chord keeps the last value while the replacement attaches.
      const next = Math.floor(turnsThrough(value.entries) / PAGE_TURNS);
      if (next !== page.value) page.set(next);

      if (context.value?.through !== through(value) || context.value?.agent !== value.docs["pi.agent"]) await readContext(value, ctx);
    });
    self.on(sessionState, async ({value}, ctx) => {
      const target = value.conversation === conversationId ? value.redoConversation : undefined;
      if (redo.value.conversation !== target) redo.set(await transcript.value.redoPage(value, ctx));
    });
    const view = derivedState(self, [raw, sessionState, redo, context], ([current, state, tail, read]) => {
      const matching = state.conversation === conversationId && state.redoConversation === tail.conversation;
      return chatDocument({view: current, state, ...(matching ? tail : {undone: []}), contextUsage: read!.usage});
    });
    return {view};
  });

  host.serve(InboxService, ({conversationId}, principal, self) => {
    if (principal.kind !== "owner") throw forbidden("Only the owner may manage pending messages.");

    self.get(SessionRuntime, {});
    const session = nativeOf(self, SessionNative);
    const id = conversationId as ConversationId;

    return {
      read: method((input, ctx) => session().file.inbox.read(id, input, ctx)),
      edit: method((input, ctx) => session().file.inbox.edit(id, input, withoutAbortSignal(ctx))),
      remove: method((input, ctx) => session().file.inbox.remove(id, input, withoutAbortSignal(ctx))),
      reorder: method((input, ctx) => session().file.inbox.reorder(id, input, withoutAbortSignal(ctx))),
    };
  });

  host.serve(
    ChatService,
    ({conversationId}, principal, _admitted, self) => {
      const {sessionState} = self.get(SessionRuntime, {});
      const session = nativeOf(self, SessionNative);
      const id = conversationId as ConversationId;
      // Owners open FollowedChat, which checks the address before loading history. The server needs no view.
      if (principal.kind === "server") {
        self.open(
          async () => {
            if (sessionState.value.conversation !== id) throw broken(new StaleConversation());
          },
          () => undefined
        );
      }
      const navigate = (input: Navigation, ctx: Context) => session().file.navigate(id, input, withoutAbortSignal(ctx));
      return {
        view: () => self.get(FollowedChat, {conversationId}).view,
        send: method((input, ctx) => session().file.send(id, input, withoutAbortSignal(ctx))),
        abort: action((ctx) => session().file.abort(id, ctx)),
        selectModel: method((input, ctx) => session().file.selectModel(id, input, ctx)),
        history: method((input, ctx) => session().file.transcript(id).loadHistory(input, ctx)),
        compact: method((input, ctx) => session().compact(id, input, ctx)),
        undo: action((ctx) => navigate({kind: "undo"}, ctx)),
        redo: action((ctx) => navigate({kind: "redo"}, ctx)),
        revert: method(({turnId}, ctx) => navigate({kind: "revert", turnId}, ctx)),
      };
    },
    {
      admit: (_params, principal) =>
        constant(principal.kind === "owner" || principal.kind === "server" ? allow({granted: [principal.kind]}) : deny("Only the owner may use a session's chat.")),
    }
  );
});
