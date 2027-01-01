import type {ChordStore} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {withoutAbortSignal} from "@earendil-works/chord/context";
import type {Models} from "@earendil-works/pi-ai";
import type {ConversationId} from "@earendil-works/pi-durable";
import type {CompactSessionPayload} from "@supernova/contracts/services/chat/procedures";
import type {SessionActivity, SessionReport} from "@supernova/contracts/services/catalog/procedures";
import {sessionActivityOf} from "@supernova/contracts/services/catalog/procedures";
import type {PromptFiles, PromptHandle} from "@supernova/engine/features/workspace/contract";
import type {ChatRuntime} from "@supernova/engine/features/chat/contract";
import type {SettingsFiles} from "@supernova/engine/features/settings/contract";
import type {SessionRecord} from "@supernova/engine/features/catalog/contract";
import {generateSessionTitle} from "@supernova/engine/features/chat/lib/session-title";
import {SessionBusy, StaleConversation} from "@supernova/engine/features/chat/lib/active-work";
import {SessionFile} from "@supernova/engine/features/chat/natives/session-file";
import type {PiExtensions, SessionExtensions} from "@supernova/engine/features/extensions/contract";
import {errorMessage} from "@supernova/engine/lib/errors";

export interface SessionDeps extends ChatRuntime {
  readonly promptFiles: Pick<PromptFiles, "watch">;
  readonly models: Models;
  readonly settings: SettingsFiles;
  /** Pi extensions and packages, until Chord plugins replace them. */
  readonly piExtensions: PiExtensions;
  readonly record: SessionRecord;
  /** The session host's store. */
  readonly store: ChordStore;
}

export interface SessionPorts {
  readonly report: (report: SessionReport) => Promise<void>;
}

function cwdOf(record: SessionRecord): string {
  return record.worktree?.path ?? record.projectPath;
}

export class Session {
  private readonly deps: SessionDeps;
  private readonly ports: SessionPorts;
  public readonly file: SessionFile;
  private readonly prompt: PromptHandle;
  private piExtensions: SessionExtensions;

  private constructor(input: {
    readonly deps: SessionDeps;
    readonly ports: SessionPorts;
    readonly file: SessionFile;
    readonly prompt: PromptHandle;
    readonly piExtensions: SessionExtensions;
  }) {
    this.deps = input.deps;
    this.ports = input.ports;
    this.file = input.file;
    this.prompt = input.prompt;
    this.piExtensions = input.piExtensions;
  }

  public static async open(deps: SessionDeps, ports: SessionPorts, context: Context): Promise<Session> {
    const cwd = cwdOf(deps.record);
    const prompt = await deps.promptFiles.watch(cwd, {
      warn: (message) => void ports.report({kind: "notice", notice: {level: "warning", message}}).catch(() => undefined),
    });
    let file: SessionFile | undefined;
    try {
      context.abortSignal?.throwIfAborted();
      const piExtensions = await Session.loadPiExtensions(deps, ports);
      let titled = deps.record.title !== undefined;
      let reportedActivity: SessionActivity | undefined;
      file = await SessionFile.open(
        {
          cwd,
          prompt,
          models: deps.models,
          settings: () => deps.settings.for(cwd),
          images: deps.images,
          extensions: () => [...deps.extensions, ...piExtensions.extensions],
          sessionId: deps.record.id,
          store: deps.store,
          onLive: (live, sentAt) => {
            const activity = sessionActivityOf(live);
            if (activity === reportedActivity) return;
            const at = activity === "idle" && reportedActivity !== undefined ? Date.now() : sentAt;
            reportedActivity = activity;
            void ports.report({kind: "activity", activity, ...(at === undefined ? {} : {at: new Date(at).toISOString()})}).catch(() => undefined);
          },
          onUnanswered: (message) => void ports.report({kind: "notice", notice: {level: "error", message}}).catch(() => undefined),
          onPlaced: (model, contentParts) => {
            if (titled) return;
            titled = true;
            generateSessionTitle(deps.models, {contentParts, model})
              .then((title) => ports.report({kind: "title", title}))
              .catch(() => undefined);
          },
          onEntriesCommitted: (at) => void ports.report({kind: "entries", at}).catch(() => undefined),
          onReport: (report) => {
            const {kind, error} = report;
            const level = kind === "task_faulted" ? "error" : "warning";
            void ports.report({kind: "notice", notice: {level, message: errorMessage(error, String(error))}}).catch(() => undefined);
          },
        },
        context
      );
      await piExtensions.start();
      return new Session({deps, ports, file, prompt, piExtensions});
    } catch (error) {
      await file?.close(withoutAbortSignal(context)).catch((cause) => console.error("[session] Failed to close session file:", cause));
      await prompt.close().catch((cause) => console.error("[session] Failed to close prompt watch:", cause));
      throw error;
    }
  }

  // Pi extensions: loaded per project, their notices reported in the session.
  private static loadPiExtensions(deps: SessionDeps, ports: SessionPorts): Promise<SessionExtensions> {
    return deps.piExtensions.forSession(cwdOf(deps.record), (notice) => void ports.report({kind: "notice", notice: {level: "warning", ...notice}}).catch(() => undefined));
  }

  // Pi extensions: an update replaces this session's with the new ones; running work keeps the old code.
  public async reloadExtensions(): Promise<void> {
    await this.piExtensions.stop("reload");
    const piExtensions = await Session.loadPiExtensions(this.deps, this.ports);
    this.file.replaceExtensions([...this.deps.extensions, ...piExtensions.extensions]);
    this.piExtensions = piExtensions;
    await piExtensions.start();
  }

  public async close(context: Context): Promise<void> {
    try {
      await this.piExtensions.stop("quit");
    } finally {
      try {
        await this.file.close(context);
      } finally {
        await this.prompt.close();
      }
    }
  }

  public async compact(target: ConversationId, input: CompactSessionPayload, context: Context): Promise<void> {
    try {
      await this.file.compact(target, input.modelReference, withoutAbortSignal(context));
    } catch (cause) {
      if (cause instanceof SessionBusy || cause instanceof StaleConversation) throw cause;
      await this.ports.report({kind: "notice", notice: {level: "error", message: errorMessage(cause, "Failed to compact session.")}}).catch(() => undefined);
    }
  }
}
