import type {ChordStore} from "@earendil-works/chord";
import type {Context} from "@earendil-works/chord/context";
import {withoutAbortSignal} from "@earendil-works/chord/context";
import type {Models} from "@earendil-works/pi-ai";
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
import type {SessionActivity, SessionReport} from "@supernova/contracts/services/sessions/procedures";
import {sessionActivityOf} from "@supernova/contracts/services/sessions/procedures";
import type {ChatRuntime} from "@supernova/agent-runtime/features/chat/contract";
import type {SettingsFiles} from "@supernova/agent-runtime/features/settings/contract";
import type {SessionRecord} from "@supernova/agent-runtime/features/sessions/contract";
import {generateSessionTitle} from "@supernova/agent-runtime/features/chat/lib/session-title";
import {SessionBusy} from "@supernova/agent-runtime/features/chat/lib/commands/admission";
import {NAVIGATION_TASK} from "@supernova/agent-runtime/features/chat/lib/checkpoints/navigation";
import {SessionFile} from "@supernova/agent-runtime/features/chat/natives/session-file";
import {TURN_TASK} from "@supernova/agent-runtime/features/chat/lib/turns/task";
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

function cwdOf(record: SessionRecord): string {
  return record.worktree?.path ?? record.projectPath;
}

export class Chat {
  public readonly transcript: Transcript;
  private readonly deps: ChatDeps;
  private readonly ports: ChatPorts;
  private readonly file: SessionFile;
  private piExtensions: SessionExtensions;
  private reportedActivity: SessionActivity | "preparing" | undefined;

  private constructor(input: {readonly deps: ChatDeps; readonly ports: ChatPorts; readonly file: SessionFile; readonly piExtensions: SessionExtensions}) {
    this.deps = input.deps;
    this.ports = input.ports;
    this.file = input.file;
    this.piExtensions = input.piExtensions;
    this.transcript = input.file.transcript;
  }

  public static async open(deps: ChatDeps, ports: ChatPorts, context: Context): Promise<Chat> {
    const cwd = cwdOf(deps.record);
    // Read when the session opens: an edit to AGENTS.md or a skill shows in a session opened after it.
    const resources = await deps.resources.load(cwd);
    const piExtensions = await Chat.loadPiExtensions(deps, ports);
    let titled = deps.record.title !== undefined;
    const file = await SessionFile.open(
      {
        cwd,
        models: deps.models,
        settings: () => deps.settings.for(cwd),
        images: deps.images,
        skills: deps.resources,
        resources: () => resources,
        extensions: () => [...deps.extensions, ...piExtensions.extensions],
        sessionId: deps.record.id,
        store: deps.store,
        checkpoints: deps.checkpointStore,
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
          const level = kind === "task_faulted" || (kind === "task_error" && (report.task.kind === TURN_TASK || report.task.kind === NAVIGATION_TASK)) ? "error" : "warning";
          void ports.report({kind: "notice", notice: {level, message: errorMessage(error, String(error))}}).catch(() => undefined);
        },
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

  public async updateActivity(frame: TranscriptFrame): Promise<void> {
    const live = (frame.view.docs["pi.live"] ?? {}) as LiveState;
    const activity = sessionActivityOf(live, frame.checkpoint);
    // Busy starts before placement. Anchor the sidebar when the actual user entry lands, also on resume.
    const stage = frame.checkpoint === "before" ? "preparing" : activity;
    if (stage === this.reportedActivity) return;
    const sentAt = live.run || frame.checkpoint === "after" ? frame.view.entries.findLast(isTurnStart)?.model?.[0]?.timestamp : undefined;
    const at = activity === "idle" && this.reportedActivity !== undefined ? Date.now() : sentAt;
    this.reportedActivity = stage;
    await this.ports.report({kind: "activity", activity, ...(at === undefined ? {} : {at: new Date(at).toISOString()})}).catch(() => undefined);
  }

  public loadHistory(input: LoadHistoryPayload, context: Context): Promise<LoadHistoryResult> {
    return this.transcript.loadHistory(input, context);
  }

  public abort(context: Context, archive: boolean): Promise<void> {
    return this.file.stop(context, archive);
  }

  public forkSeed(turnId: string, context: Context): Promise<ForkSeed> {
    return this.file.forkSeed(turnId, context);
  }

  public seed(seed: ForkSeed, context: Context): Promise<void> {
    return this.file.seed(seed, context);
  }

  public sendMessage(input: SendMessagePayload, context: Context): Promise<void> {
    return this.file.send(input, withoutAbortSignal(context));
  }

  public async compact(input: CompactSessionPayload, context: Context): Promise<void> {
    try {
      await this.file.compact(input.modelReference, withoutAbortSignal(context));
    } catch (cause) {
      if (cause instanceof SessionBusy) throw cause;
      await this.ports.report({kind: "notice", notice: {level: "error", message: errorMessage(cause, "Failed to compact session.")}}).catch(() => undefined);
    }
  }

  public undoCheckpoint(input: UndoCheckpointPayload, context: Context): Promise<void> {
    return this.file.navigate({kind: "undo", force: input.force ?? false}, withoutAbortSignal(context));
  }

  public redoCheckpoint(input: RedoCheckpointPayload, context: Context): Promise<void> {
    return this.file.navigate({kind: "redo", force: input.force ?? false}, withoutAbortSignal(context));
  }

  public revertToMessage(input: RevertToMessagePayload, context: Context): Promise<void> {
    return this.file.navigate({kind: "revert", turnId: input.turnId, force: input.force ?? false}, withoutAbortSignal(context));
  }
}
