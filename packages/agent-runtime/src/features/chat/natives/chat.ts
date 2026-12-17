import type {ChordStore} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {BACKGROUND_CONTEXT, withoutAbortSignal} from "@earendil-works/chord/context";
import type {Api, ImageContent, Model, Models, ModelThinkingLevel} from "@earendil-works/pi-ai";
import type {LiveState} from "@earendil-works/pi-durable";
import type {
  CompactSessionPayload,
  ForkSeed,
  LoadHistoryPayload,
  LoadHistoryResult,
  RedoCheckpointPayload,
  RevertToMessagePayload,
  SendMessagePayload,
  UndoCheckpointPayload,
} from "@supernova/contracts/services/chat/procedures";
import type {UserMessageAttachmentPart, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {SessionActivity, SessionReport} from "@supernova/contracts/services/sessions/procedures";
import {sessionActivityOf} from "@supernova/contracts/services/sessions/procedures";
import type {ChatRuntime} from "@supernova/agent-runtime/features/chat/contract";
import type {SettingsFiles} from "@supernova/agent-runtime/features/settings/contract";
import type {ModelReference} from "@supernova/contracts/services/sessions/schemas";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import {generateSessionTitle} from "@supernova/agent-runtime/features/chat/lib/session-title";
import {prepareImages} from "@supernova/agent-runtime/features/chat/lib/user-message/images";
import {messageText} from "@supernova/agent-runtime/features/chat/lib/user-message/text";
import type {SessionModel} from "@supernova/agent-runtime/features/chat/natives/session-file";
import {SessionFile} from "@supernova/agent-runtime/features/chat/natives/session-file";
import type {Transcript, TranscriptFrame} from "@supernova/agent-runtime/features/chat/natives/transcript";
import type {PiExtensions, SessionExtensions} from "@supernova/agent-runtime/features/extensions/contract";
import {isTurnStart} from "@supernova/agent-runtime/features/chat/lib/transcript/history-pages";
import {errorMessage} from "@supernova/agent-runtime/lib/errors";

export interface ChatDeps extends ChatRuntime {
  readonly models: Models;
  readonly settings: SettingsFiles;
  /** Pi extensions and packages, until Chord plugins replace them. */
  readonly piExtensions: PiExtensions;
  readonly record: SessionRecord;
  /** The session host's store. */
  readonly store: ChordStore;
}

export interface ChatPorts {
  readonly report: (report: SessionReport) => Promise<void>;
}

const BUSY = "Session already has active work.";
const PI_THINKING_LEVELS = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"] satisfies ModelThinkingLevel[]);

function toPiThinkingLevel(value: string | undefined): ModelThinkingLevel {
  return value && PI_THINKING_LEVELS.has(value) ? (value as ModelThinkingLevel) : "off";
}

/** The full catalog, not the availability snapshot, which lags provider registration: credentials are checked at send. */
function findSelectedModel(models: Models, modelReference: ModelReference): Model<Api> {
  const model = models.getModel(modelReference.providerId, modelReference.id);
  if (!model) throw new Error("Selected model is not available.");
  return model;
}

function imagesOf(contentParts: readonly UserMessageContentPart[]): ImageContent[] {
  return contentParts
    .filter((part): part is UserMessageAttachmentPart => part.type === "attachment" && part.kind === "image" && Boolean(part.contentBase64))
    .map((part) => ({data: part.contentBase64 ?? "", mimeType: part.mime, type: "image"}));
}

function cwdOf(record: SessionRecord): string {
  return record.worktree?.path ?? record.projectPath;
}

export class Chat {
  public readonly transcript: Transcript;
  // `deps.record` is as the host started; title and pin change only in the catalog.
  private readonly deps: ChatDeps;
  private readonly ports: ChatPorts;
  private readonly file: SessionFile;
  private readonly cwd: string;

  private piExtensions: SessionExtensions;
  private titled: boolean;
  private activity: SessionActivity | undefined;

  // Durable knows nothing of checkpoint navigation, so it cannot say this session is busy with one.
  private commandRunning = false;
  private cancelled = false;
  private frozen = false;
  private sending = 0;
  private settling: Promise<void> | undefined;

  private constructor(input: {readonly deps: ChatDeps; readonly ports: ChatPorts; readonly file: SessionFile; readonly piExtensions: SessionExtensions}) {
    this.deps = input.deps;
    this.ports = input.ports;
    this.file = input.file;
    this.piExtensions = input.piExtensions;
    this.transcript = input.file.transcript;
    this.cwd = cwdOf(input.deps.record);
    this.titled = input.deps.record.title !== undefined;
  }

  public static async open(deps: ChatDeps, ports: ChatPorts, context: Context): Promise<Chat> {
    const cwd = cwdOf(deps.record);
    // Read when the session opens: an edit to AGENTS.md or a skill shows in a session opened after it.
    const resources = await deps.resources.load(cwd);
    const piExtensions = await Chat.loadPiExtensions(deps, ports);

    const file = await SessionFile.open(
      {
        cwd,
        models: deps.models,
        settings: () => deps.settings.for(cwd),
        images: deps.images,
        resources: () => resources,
        extensions: () => [...deps.extensions, ...piExtensions.extensions],
        sessionId: deps.record.id,
        store: deps.store,
        checkpoints: deps.checkpointStore,
        onEntriesCommitted: (at) => void ports.report({kind: "entries", at}).catch(() => undefined),
        onReport: (error) => void ports.report({kind: "notice", notice: {level: "warning", message: errorMessage(error, String(error))}}).catch(() => undefined),
      },
      context
    );
    try {
      await piExtensions.start();
      return new Chat({deps, ports, file, piExtensions});
    } catch (error) {
      await file.close(withoutAbortSignal(context));
      throw error;
    }
  }

  // Pi extensions: loaded per project, their notices reported in the session.
  private static loadPiExtensions(deps: ChatDeps, ports: ChatPorts): Promise<SessionExtensions> {
    return deps.piExtensions.forSession(cwdOf(deps.record), (notice) => void ports.report({kind: "notice", notice: {level: "warning", ...notice}}).catch(() => undefined));
  }

  // Pi extensions: an update replaces this session's with the new ones; running work keeps the old code.
  public async reload(): Promise<void> {
    await this.piExtensions.stop("reload");
    const piExtensions = await Chat.loadPiExtensions(this.deps, this.ports);
    this.file.replaceExtensions([...this.deps.extensions, ...piExtensions.extensions]);
    this.piExtensions = piExtensions;
    await piExtensions.start();
  }

  public async close(context: Context): Promise<void> {
    await this.piExtensions.stop("quit");
    await this.file.close(context);
  }

  public async updateActivity(frame: TranscriptFrame, context: Context): Promise<void> {
    const live = (frame.view.docs["pi.live"] ?? {}) as LiveState;
    const activity = sessionActivityOf(live);
    if (activity !== this.activity) {
      // A resumed run keeps the time of its durable user entry, not the time the host reopened.
      const at = activity === "idle" && this.activity !== undefined ? Date.now() : live.run && frame.view.entries.findLast(isTurnStart)?.model?.[0]?.timestamp;
      this.activity = activity;
      await this.ports.report({kind: "activity", activity, ...(at === undefined ? {} : {at: new Date(at).toISOString()})}).catch(() => undefined);
    }

    if (activity === "idle") {
      const settling = this.file.recordAfterTurnCheckpoints(context);
      this.settling = settling;
      try {
        await settling;
      } finally {
        if (this.settling === settling) this.settling = undefined;
      }
    }
  }

  public loadHistory(input: LoadHistoryPayload, context: Context): Promise<LoadHistoryResult> {
    return this.transcript.loadHistory(input, context);
  }

  public async abort(context: Context): Promise<void> {
    this.cancelled = true;
    await this.file.stop(context);
  }

  public forkSeed(turnId: string, context: Context): Promise<ForkSeed> {
    return this.file.forkSeed(turnId, context);
  }

  public seed(seed: ForkSeed, context: Context): Promise<void> {
    return this.file.seed(seed, context);
  }

  /** Block new admissions before checking Durable: status reports can lag committed work. */
  public async freeze(): Promise<() => void> {
    if (this.commandRunning || this.sending || this.frozen) throw new Error(BUSY);
    this.frozen = true;
    try {
      if (await this.file.isRunning(BACKGROUND_CONTEXT)) throw new Error(BUSY);
      // A completed turn can already be visible while the after-checkpoint is still being written.
      await this.settling;
      return () => {
        this.frozen = false;
      };
    } catch (error) {
      this.frozen = false;
      throw error;
    }
  }

  public async sendMessage(input: SendMessagePayload, context: Context): Promise<void> {
    if (this.commandRunning || this.frozen) throw new Error(BUSY);
    this.sending++;
    try {
      await this.send(input, context);
    } finally {
      this.sending--;
    }
  }

  private async send(input: SendMessagePayload, context: Context): Promise<void> {
    this.cancelled = false;

    const model = findSelectedModel(this.deps.models, input.modelReference);
    if (!(await this.deps.models.checkAuth(model.provider))) throw new Error(`No API key for ${model.provider}/${model.id}`);

    if (!this.titled) {
      this.titled = true;
      generateSessionTitle(this.deps.models, {contentParts: input.contentParts, model})
        .then((title) => this.ports.report({kind: "title", title}))
        .catch(() => undefined);
    }

    const prompt = await messageText({contentParts: input.contentParts, projectPath: this.cwd, resources: this.deps.resources});
    // Kept without their bytes: images are shown from the entry's content, other attachments are in the text.
    const contentParts = input.contentParts.map((part) => (part.type === "attachment" ? {...part, contentBase64: undefined} : part));
    const {images, hints} = await prepareImages(imagesOf(input.contentParts), {
      autoResize: this.deps.settings.for(this.cwd).imageAutoResize,
      model: model as never,
      processor: this.deps.images,
    });
    const text = hints.length > 0 ? `${prompt}\n\n${hints.join("\n")}` : prompt;

    if (this.cancelled) throw new Error("Session was cancelled.");

    // Once the message is being placed, its turn record must land even if the caller leaves.
    const sent = await this.file.send(
      {
        content: images.length > 0 ? [{type: "text", text}, ...images] : text,
        contentParts,
        captureCheckpoint: input.captureCheckpoints ?? true,
        model: {provider: model.provider, modelId: model.id, thinkingLevel: toPiThinkingLevel(input.modelReference.thinkingLevel)},
      },
      withoutAbortSignal(context)
    );

    void sent.answered().then(
      (settled) => {
        // Aborts are the user's; model errors show in the turn.
        if (settled.status === "unanswered" && settled.reason !== "aborted" && settled.reason !== "model_error") {
          this.reportError(typeof settled.detail === "string" ? settled.detail : `The message was not answered (${settled.reason}).`);
        }
      },
      // Closing the session ends the wait, not the turn, which resumes when it opens again.
      () => undefined
    );
  }

  public compact(input: CompactSessionPayload, context: Context): Promise<void> {
    return this.command(context, async (commandContext) => {
      try {
        await this.file.compact(this.model(input.modelReference), commandContext);
      } catch (cause) {
        this.reportError(errorMessage(cause, "Failed to compact session."));
      }
    });
  }

  public undoCheckpoint(input: UndoCheckpointPayload, context: Context): Promise<void> {
    return this.command(context, (commandContext) =>
      this.file.navigate(
        input.force ?? false,
        ({active}) => {
          if (active === 0) throw new Error("No checkpoint is available to undo.");
          return active - 1;
        },
        commandContext
      )
    );
  }

  public redoCheckpoint(input: RedoCheckpointPayload, context: Context): Promise<void> {
    return this.command(context, (commandContext) =>
      this.file.navigate(
        input.force ?? false,
        ({turns, active}) => {
          if (active >= turns.length) throw new Error("No checkpoint is available to redo.");
          return active + 1;
        },
        commandContext
      )
    );
  }

  public revertToMessage(input: RevertToMessagePayload, context: Context): Promise<void> {
    return this.command(context, (commandContext) =>
      this.file.navigate(
        input.force ?? false,
        ({turns, active}) => {
          const index = turns.findIndex((turn) => turn.turnId === input.turnId);
          if (index === -1) throw new Error("Checkpoint target was not found.");
          return index < active ? index : index + 1;
        },
        commandContext
      )
    );
  }

  private async command(context: Context, run: (context: Context) => Promise<void>): Promise<void> {
    if (this.commandRunning || this.frozen) throw new Error(BUSY);
    this.commandRunning = true;
    this.cancelled = false;
    try {
      if (await this.file.isRunning(context)) throw new Error(BUSY);
      // A restore or compaction must not stop halfway because the caller left.
      await run(withoutAbortSignal(context));
      await this.ports.report({kind: "entries", at: new Date().toISOString()}).catch(() => undefined);
    } finally {
      this.commandRunning = false;
    }
  }

  private model(reference: CompactSessionPayload["modelReference"]): SessionModel {
    const model = findSelectedModel(this.deps.models, reference);
    return {provider: model.provider, modelId: model.id, thinkingLevel: toPiThinkingLevel(reference.thinkingLevel)};
  }

  private reportError(message: string): void {
    void this.ports.report({kind: "notice", notice: {level: "error", message}}).catch(() => undefined);
  }
}
