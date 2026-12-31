import type {Context} from "@earendil-works/chord/context";
import type {Models} from "@earendil-works/pi-ai";
import type {AgentState, ConversationId, ConversationView, EntryId, EntryRecord, Observation, Observer} from "@earendil-works/pi-durable";
import type {HistorySide} from "@supernova/contracts/services/chat/procedures";
import type {ChatContextUsage, ChatEntries} from "@supernova/contracts/services/chat/schemas";
import {userEntryData} from "@supernova/contracts/services/chat/schemas";
import type {SessionState} from "@supernova/engine/features/chat/persistence/state";
import type {HarnessReader} from "@supernova/engine/features/chat/lib/storage/reads";
import {getConversation, getEntries, getLastEntryId, getLastTurn, getState, readEntries} from "@supernova/engine/features/chat/lib/storage/reads";
import {contextUsage} from "@supernova/engine/features/chat/lib/transcript/context-usage";
import {entriesSize, historyPage, isTurnStart, joinsPage, PAGE_TURNS} from "@supernova/engine/features/chat/lib/transcript/history-pages";

export interface RedoPage {
  readonly conversation?: ConversationId;
  readonly undone: readonly EntryRecord[];
  readonly lastUndoneTurnIndex?: number;
}

export class Transcript {
  private readonly id: ConversationId;
  private readonly harness: HarnessReader;
  private readonly models: Pick<Models, "getModel">;

  public constructor(id: ConversationId, input: {readonly harness: HarnessReader; readonly models: Pick<Models, "getModel">}) {
    this.id = id;
    this.harness = input.harness;
    this.models = input.models;
  }

  public async follow(observer: Observer<ConversationView>, context: Context): Promise<Observation<ConversationView>> {
    const from = await this.windowStart(this.id, context);
    // Durable counts entries, not whole turns. Never trim a single commit, even a large fork seed.
    return this.harness.observeConversation(this.id, observer, context, {
      min: Number.MAX_SAFE_INTEGER,
      max: Number.MAX_SAFE_INTEGER,
      ...(from === undefined ? {} : {from: from as EntryId}),
    });
  }

  public async redoPage(state: SessionState, context: Context): Promise<RedoPage> {
    const conversation = state.redoConversation;
    if (state.conversation !== this.id || conversation === undefined) return {undone: []};
    const end = (await getLastEntryId(this.harness, this.id, context)) ?? null;
    const undone = await this.readPage(conversation, "undone", end, context);
    const lastUndoneTurnIndex = userEntryData(await getLastTurn(this.harness, conversation, undefined, context))?.turnIndex;
    return {conversation, undone, ...(lastUndoneTurnIndex === undefined ? {} : {lastUndoneTurnIndex})};
  }

  public async contextUsage(view: ConversationView, context: Context): Promise<ChatContextUsage> {
    const agent = view.docs["pi.agent"] as AgentState | undefined;
    const contextWindow = agent?.model ? (this.models.getModel(agent.model.provider, agent.model.modelId)?.contextWindow ?? 0) : 0;

    const {entries, messages} = await (await getConversation(this.harness, this.id, context)).context(context);
    return entries.length > 0 ? contextUsage({contextWindow, entries, messages}) : {contextWindow, usedTokens: 0};
  }

  public async loadHistory(input: {readonly side: HistorySide; readonly edge: number}, context: Context): Promise<ChatEntries> {
    const {side, edge} = input;
    const conversation = this.id;
    const state = await getState(this.harness, context);
    const redoConversation = state.conversation === conversation ? state.redoConversation : undefined;
    const lastShownEntryId = redoConversation === undefined ? undefined : ((await getLastEntryId(this.harness, conversation, context)) ?? null);
    // A stale edge (another conversation, or the other side of a moved undo point) has no page here.
    const onSide =
      side === "entries"
        ? (lastShownEntryId === undefined || (lastShownEntryId !== null && edge <= lastShownEntryId)) &&
          (await getEntries(this.harness, conversation, {after: edge - 1, through: edge}, context)).some(isTurnStart)
        : lastShownEntryId !== undefined && (lastShownEntryId === null || edge > lastShownEntryId);
    if (!onSide) throw new Error(`This part of the conversation is no longer ${side === "entries" ? "shown" : "undone"}.`);

    if (side === "entries") return historyPage({side, entries: await this.readPage(conversation, side, edge - 1, context)});
    const entries = await this.readPage(redoConversation!, side, edge, context);
    const lastTurnIndex = userEntryData(await getLastTurn(this.harness, redoConversation!, undefined, context))?.turnIndex;
    return historyPage({side, entries, precedingEntryId: edge, ...(lastTurnIndex === undefined ? {} : {lastTurnIndex})});
  }

  /** The turn before the newest page, which shows the page is whole. */
  private async windowStart(conversation: ConversationId, context: Context): Promise<number | undefined> {
    let turns = 0;
    for await (const entry of readEntries(this.harness, conversation, {order: "descending"}, context)) {
      if (isTurnStart(entry) && ++turns === PAGE_TURNS + 1) return entry.id;
    }
    return undefined;
  }

  /**
   * Reads `side`'s page a turn at a time: back through `edge` on `"entries"`, forward after it on `"undone"` (`null`:
   * nothing is shown). The turn past the page is read too: it shows the page is whole.
   */
  private async readPage(conversation: ConversationId, side: HistorySide, edge: number | null, context: Context): Promise<EntryRecord[]> {
    const back = side === "entries";
    const at = edge ?? 0;
    const range = back ? {through: at, order: "descending" as const} : {after: at, order: "ascending" as const};
    const turns: EntryRecord[][] = [];
    let turn: EntryRecord[] = [];
    let turnStarted = false;
    let size = 0;
    const pageTakes = (): boolean => {
      const turnSize = entriesSize(turn);
      const joins = joinsPage(turns.length, size, turnSize);
      turns.push(turn);
      turn = [];
      turnStarted = false;
      size += turnSize;
      return joins;
    };

    for await (const entry of readEntries(this.harness, conversation, range, context)) {
      if (entry.kind === "pi.system") continue;
      // Forwards, the entries before the first turn (a leading continuation) belong to it.
      if (!back && isTurnStart(entry) && turnStarted && !pageTakes()) return turns.flat();
      turn.push(entry);
      if (isTurnStart(entry)) turnStarted = true;
      if (back && turnStarted && !pageTakes()) return turns.flat().toReversed();
    }
    // Backwards, the entries before the first turn (a leading compaction) belong to it.
    if (back && turn.length > 0 && turns.length > 0) turns.at(-1)!.push(...turn);
    else if (turn.length > 0) turns.push(turn);
    return back ? turns.flat().toReversed() : turns.flat();
  }
}
