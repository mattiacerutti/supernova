import type {Reference, Watchable} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {FoldersService} from "@supernova/contracts/services/folders/services";
import {ChatService} from "@supernova/contracts/services/chat/services";
import type {ChatOwner} from "@supernova/contracts/services/chat/services";
import type {Granted} from "@supernova/contracts/lib/ticks";
import {expectGranted} from "@supernova/agent-runtime/lib/chord/principals";
import {SessionsService, SessionStatusService} from "@supernova/contracts/services/sessions/services";
import type {ChatDocument} from "@supernova/contracts/services/chat/schemas";
import type {SessionsView} from "@supernova/contracts/services/sessions/services";
import {TERMINAL_CLOSED_CODE} from "@supernova/contracts/services/workspace/schemas";
import {TerminalService, WorkspaceService} from "@supernova/contracts/services/workspace/services";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {assistantTexts, createPiTestRuntime, fauxAssistantMessage, selectedModelReference, turnContents, waitUntil} from "@tests/support/test-runtime";
import {shellCommand, testShell, TestViewer} from "@tests/support/terminal";

const firstMessage = {contentParts: [{text: "Hi", type: "text" as const}], modelReference: selectedModelReference};

type Owned = typeof SessionsService | typeof ChatService | typeof SessionStatusService | typeof WorkspaceService | typeof TerminalService | typeof FoldersService;
/** The owner's tick of a contract that has ticks; a plain contract's reference as it is. */
type Owner<C extends Owned> = C extends typeof ChatService ? ChatOwner : C extends typeof SessionStatusService ? Granted<typeof SessionStatusService, "owner"> : Reference<C>;

function ownerOf<C extends Owned>(Type: C, ref: Reference<C>): Owner<C> {
  if (Type === (ChatService as Owned) || Type === (SessionStatusService as Owned)) return expectGranted(ref as never, "owner" as never) as unknown as Owner<C>;
  return ref as Owner<C>;
}

async function record<T>(source: Watchable<T>) {
  const values: T[] = [];
  const watch = await source.watch(context);
  values.push(watch.value);
  watch.start(async (call) => {
    if (call.kind === "value") values.push(call.value);
  });
  return {values, stop: () => watch.stop()};
}

describe("the server host over the wire", () => {
  const cleanups: Array<() => Promise<unknown>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  async function connect() {
    const pi = await createPiTestRuntime();
    cleanups.push(() => pi.unregister());
    const {server} = pi;
    const owner = server.client;
    const get = async <C extends Owned>(Type: C, params: Parameters<typeof owner.get<C>>[1], host = owner) => {
      const ref = await host.get(Type, params, context);
      cleanups.push(async () => ref.release());
      return ownerOf(Type, ref);
    };
    const tab = (host = owner, clientId: string = crypto.randomUUID()) => get(SessionsService, {clientId}, host);
    type Viewed = {readonly view: {readonly value: SessionsView}};
    const shown = async (viewed: Viewed, projectPath: string) => {
      await waitUntil(() => expect(viewed.view.value.projects[projectPath]?.loading).toBe(false));
      return viewed.view.value.projects[projectPath]!;
    };
    const ids = (viewed: Viewed, projectPath: string) => (viewed.view.value.projects[projectPath]?.items ?? []).map((item) => item.id);
    return {get, ids, owner, pi, server, shown, tab, sessions: await tab()};
  }

  it("creates a session, runs its turn on the session's host, and replicates its document to a client holding its chat", async () => {
    const {get, pi, sessions} = await connect();
    pi.faux.setResponses([fauxAssistantMessage("Hello!"), fauxAssistantMessage("Again.")]);

    const created = await sessions.create({id: "wire-session", message: firstMessage, projectPath: pi.defaultProjectRoot}, context);
    expect(created).toBeNull();

    const chat = await get(ChatService, {sessionId: "wire-session"});
    const seen = await record<ChatDocument>(chat.document);
    cleanups.push(seen.stop);
    await pi.settled("wire-session");
    await waitUntil(async () => expect(chat.document.value).toEqual(await pi.sessions.get({sessionId: "wire-session"})));
    expect(assistantTexts(chat.document.value)).toEqual(["Hello!"]);

    // A command streams back through the same document, and its turn arrives before the send resolves: the client
    // shows a sent message until then.
    expect(await chat.sendMessage({contentParts: [{text: "More", type: "text"}], modelReference: selectedModelReference}, context)).toBeNull();
    await waitUntil(() => expect(turnContents(chat.document.value)).toEqual([firstMessage.contentParts, [{text: "More", type: "text"}]]));
    await pi.settled("wire-session");
    await waitUntil(async () => expect(chat.document.value).toEqual(await pi.sessions.get({sessionId: "wire-session"})));
    expect(assistantTexts(chat.document.value)).toEqual(["Hello!", "Again."]);
    expect(seen.values.some((value) => value.live?.run !== undefined)).toBe(true);
  });

  it("finishes creation and submits the first message after the creating browser disconnects", async () => {
    const {pi, server, tab} = await connect();
    const browser = await server.connectClient();
    const sessions = await tab(browser.host);
    let loaded!: () => void;
    let resume!: () => void;
    const loading = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const load = pi.resources.load.bind(pi.resources);
    const gate = vi.spyOn(pi.resources, "load").mockImplementation(async (cwd: string) => {
      loaded();
      await paused;
      return load(cwd);
    });
    pi.faux.setResponses([fauxAssistantMessage("Finished without the browser.")]);
    try {
      const creation = sessions.create({id: "disconnected-creator", message: firstMessage, projectPath: pi.defaultProjectRoot}, context);
      const disconnected = expect(creation).rejects.toMatchObject({code: "unavailable"});
      await loading;
      browser.disconnect();
      await disconnected;
      resume();

      await waitUntil(async () => {
        if (!(await pi.store.find("disconnected-creator"))) throw new Error("The created session disappeared.");
        expect(turnContents(await pi.chat.current("disconnected-creator"))).toEqual([firstMessage.contentParts]);
      });
      await pi.settled("disconnected-creator");
      const returning = await server.connectClient();
      const chat = expectGranted(await returning.host.get(ChatService, {sessionId: "disconnected-creator"}, context), "owner");
      cleanups.push(async () => chat.release());
      expect(turnContents(chat.document.value)).toEqual([firstMessage.contentParts]);
      expect(assistantTexts(chat.document.value)).toEqual(["Finished without the browser."]);
      expect(await pi.sessions.exists({sessionId: "disconnected-creator"})).toBe(true);
    } finally {
      resume();
      gate.mockRestore();
    }
  });

  it("streams a session's document as edits: appends while it grows, never a whole replacement per partial", async () => {
    const {get, pi} = await connect();
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    const chat = await get(ChatService, {sessionId: info.id});
    const watch = await chat.document.watch(context);
    const ops: (readonly unknown[])[] = [];
    watch.start(async (call) => {
      if (call.kind === "value") ops.push(...call.ops);
    });
    cleanups.push(() => watch.stop());
    pi.faux.setResponses([fauxAssistantMessage(`Streamed. ${"word ".repeat(100)}`)]);

    await pi.chat.sendMessage({contentParts: [{text: "Go", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
    await pi.settled(info.id);
    await waitUntil(async () => expect(chat.document.value).toEqual(await pi.sessions.get({sessionId: info.id})));

    expect(ops.length).toBeGreaterThan(0);
    // No root replacement, and the history pages were not sent again whole.
    expect(ops.some((op) => op[0] === "r")).toBe(false);
    expect(ops.some((op) => op[0] === "s" && JSON.stringify(op[1]) === JSON.stringify(["entries", "items"]))).toBe(false);
  });

  it("keeps the open session's record from the catalog, through a rename and a pin, without its host publishing", async () => {
    const {get, pi, sessions} = await connect();
    const {info} = await pi.createSession();
    await pi.appendConversation(info.id);
    const chat = await get(ChatService, {sessionId: info.id});
    expect(await sessions.openSession({sessionId: info.id}, context)).toBeNull();
    await waitUntil(() => expect(sessions.view.value.open).toMatchObject({id: info.id, title: "Generated title", pinned: false}));
    const conversation = await chat.document.watch(context);
    const published: unknown[] = [];
    conversation.start(async (call) => {
      if (call.kind === "value") published.push(call.ops);
    });
    cleanups.push(() => conversation.stop());

    expect(await sessions.rename({sessionId: info.id, title: "Fix login"}, context)).toBeNull();
    expect(await sessions.pin({sessionId: info.id, pinned: true}, context)).toBeNull();
    await waitUntil(() => expect(sessions.view.value.open).toMatchObject({title: "Fix login", pinned: true, projectPath: pi.defaultProjectRoot}));
    // The conversation carries no copy of the record, so nothing about it changed.
    expect(published.filter((ops) => (ops as readonly unknown[]).length > 0)).toEqual([]);
    expect(chat.document.value).not.toHaveProperty("title");

    // Archived, the record is gone for the page too; closing clears the slot.
    expect(await sessions.archive({projectPath: pi.defaultProjectRoot, sessionId: info.id}, context)).toBeDefined();
    await waitUntil(() => expect(sessions.view.value.open).toBeNull());
    expect(await sessions.closeSession(context)).toBeNull();
  });

  it("serves a session again after every client released it, from its current document, and its work runs on", async () => {
    const {get, owner, pi, sessions} = await connect();
    pi.faux.setResponses([fauxAssistantMessage("First."), fauxAssistantMessage("Second.")]);
    await sessions.create({id: "released", message: firstMessage, projectPath: pi.defaultProjectRoot}, context);
    await pi.settled("released");

    const first = ownerOf(ChatService, await owner.get(ChatService, {sessionId: "released"}, context));
    expect(await first.sendMessage({contentParts: [{text: "More", type: "text"}], modelReference: selectedModelReference}, context)).toBeNull();
    first.release();
    // The session's work runs on without a client: its host is kept until release.
    await pi.settled("released");

    const chat = await get(ChatService, {sessionId: "released"});
    await waitUntil(async () => expect(chat.document.value).toEqual(await pi.sessions.get({sessionId: "released"})));
    expect(assistantTexts(chat.document.value)).toEqual(["First.", "Second."]);
  });

  it("runs two sessions on independent hosts", async () => {
    const {get, pi, sessions} = await connect();
    pi.faux.setResponses([fauxAssistantMessage("One."), fauxAssistantMessage("Two.")]);
    await sessions.create({id: "one", message: firstMessage, projectPath: pi.defaultProjectRoot}, context);
    await sessions.create({id: "two", message: firstMessage, projectPath: pi.defaultProjectRoot}, context);
    await pi.settled("one");
    await pi.settled("two");

    const one = await get(ChatService, {sessionId: "one"});
    const two = await get(ChatService, {sessionId: "two"});
    await waitUntil(() => expect([assistantTexts(one.document.value), assistantTexts(two.document.value)]).toEqual([["One."], ["Two."]]));
  });

  it("keeps a shown project's window current: creates, renames, pins and archives, without skipping after a reorder", async () => {
    const {ids, pi, sessions, shown, tab} = await connect();
    const project = pi.defaultProjectRoot;
    for (const id of ["first", "second", "third"]) await sessions.create({id, projectPath: project}, context);
    const list = await tab();
    expect(await list.showProject({projectPath: project, depth: 2}, context)).toBeNull();
    expect((await shown(list, project)).items).toHaveLength(2);
    expect((await shown(list, project)).hasMore).toBe(true);

    expect(await sessions.pin({sessionId: "first", pinned: true}, context)).toBeNull();
    await waitUntil(() => expect(ids(list, project)[0]).toBe("first"));

    expect(await list.loadMore({projectPath: project, by: 2}, context)).toBeNull();
    await waitUntil(() => expect(list.view.value.projects[project]?.depth).toBe(4));
    expect((await shown(list, project)).items.map((item) => item.id).toSorted()).toEqual(["first", "second", "third"]);
    expect(list.view.value.projects[project]?.hasMore).toBe(false);

    await sessions.create({id: "fourth", projectPath: project}, context);
    await waitUntil(() => expect(ids(list, project)).toContain("fourth"));
    expect(await sessions.archive({projectPath: project, sessionId: "first"}, context)).toBeDefined();
    await waitUntil(() => expect(ids(list, project)).not.toContain("first"));
    await expect(list.showProject({projectPath: project, depth: 0}, context)).rejects.toMatchObject({code: "invalid", reason: "args"});
  });

  it("holds a window per shown project in one tab's view, keeps tabs apart, and shares one between references", async () => {
    const {ids, owner, pi, server, sessions, shown, tab} = await connect();
    const [one, two] = [`${pi.defaultProjectRoot}/one`, `${pi.defaultProjectRoot}/two`];
    await sessions.create({id: "a", projectPath: one}, context);
    await sessions.create({id: "b", projectPath: two}, context);

    const list = await tab();
    await list.showProject({projectPath: one, depth: 5}, context);
    await list.showProject({projectPath: two, depth: 5}, context);
    expect((await shown(list, one)).items.map((item) => item.id)).toEqual(["a"]);
    expect((await shown(list, two)).items.map((item) => item.id)).toEqual(["b"]);
    // Hidden, a project leaves the view and stops being kept current.
    await list.hideProject({projectPath: two}, context);
    await waitUntil(() => expect(Object.keys(list.view.value.projects)).toEqual([one]));

    const other = await tab(owner);
    expect(other.view.value.projects).toEqual({});

    // Two references with one client id, over different links, are one view.
    const clientId = crypto.randomUUID();
    const first = await tab(owner, clientId);
    const second = await tab((await server.connectClient()).host, clientId);
    await first.showProject({projectPath: one, depth: 5}, context);
    await shown(second, one);
    first.release();
    // Still held by the other reference: still kept current.
    await sessions.create({id: "c", projectPath: one}, context);
    await waitUntil(() => expect(ids(second, one).toSorted()).toEqual(["a", "c"]));
  });

  it("searches titles across projects a page at a time, newest first", async () => {
    const {pi, sessions} = await connect();
    const project = pi.defaultProjectRoot;
    for (const id of ["one", "two", "three"]) {
      await sessions.create({id, projectPath: project}, context);
      await sessions.rename({sessionId: id, title: `Login ${id}`}, context);
    }
    await sessions.create({id: "other", projectPath: project}, context);

    const first = await sessions.search({text: "login", projectPaths: [project], limit: 2}, context);
    expect(first.sessions.map((session) => session.id)).toEqual(["three", "two"]);
    expect(first.nextCursor).not.toBeNull();
    const rest = await sessions.search({text: "login", projectPaths: [project], limit: 2, cursor: first.nextCursor!}, context);
    expect(rest).toMatchObject({sessions: [{id: "one"}], nextCursor: null});
    // A cursor the client made up fails rather than reading from an arbitrary position.
    await expect(sessions.search({text: "login", projectPaths: [project], limit: 2, cursor: "nonsense"}, context)).rejects.toMatchObject({code: "internal"});
  });

  it("reports live status: running while a turn runs, idle and gone from status when it ends", async () => {
    const {get, pi} = await connect();
    const {info} = await pi.createSession();
    const status = await get(SessionStatusService, {});
    const seen = await record(status.statuses);
    cleanups.push(seen.stop);
    pi.faux.setResponses([fauxAssistantMessage("Done.")]);

    await pi.chat.sendMessage({contentParts: [{text: "Go", type: "text"}], modelReference: selectedModelReference, sessionId: info.id});
    await pi.settled(info.id);

    await waitUntil(() => expect(seen.values.some((value) => value.sessions[info.id]?.activity === "running")).toBe(true));
    await waitUntil(() => expect(status.statuses.value.sessions[info.id]).toBeUndefined());
  });

  it("refuses browsers the workers' and the server's ticks, and workers anything of another session", async () => {
    const {owner, pi, server, sessions} = await connect();
    await sessions.create({id: "mine", projectPath: pi.defaultProjectRoot}, context);
    // A browser is granted the owner tick only: the reporting method is not there, and a forged call is refused.
    const status = await owner.get(SessionStatusService, {}, context);
    expect([...status.granted]).toEqual(expect.arrayContaining(["owner", "statuses"]));
    expect(status.granted.has("report")).toBe(false);
    expect(status.report).toBeUndefined();
    status.release();
    // A browser's chat is the owner's, never the server's: the workflows' methods are not reachable from it.
    const chat = await owner.get(ChatService, {sessionId: "mine"}, context);
    expect(chat.granted.has("owner")).toBe(true);
    expect(chat.granted.has("server")).toBe(false);
    expect(chat.forkSeed).toBeUndefined();
    expect(chat.seed).toBeUndefined();
    chat.release();

    // A session host acts as its worker principal: it reports for its own session, and gets no tab's view.
    const {host} = await server.connectClient({kind: "worker", sessionId: "mine", generation: 0});
    const worker = await host.get(SessionStatusService, {}, context);
    expect(worker.granted.has("worker")).toBe(true);
    expect(worker.statuses).toBeUndefined();
    worker.release();
    await expect(host.get(SessionsService, {clientId: "x"}, context, {readyTimeout: 500})).rejects.toMatchObject({code: "forbidden"});
    await expect(host.get(ChatService, {sessionId: "someone-else"}, context, {readyTimeout: 500})).rejects.toBeDefined();
  });

  it("drops a report of a host generation that stopped", async () => {
    const {get, pi, server} = await connect();
    const {info} = await pi.createSession();
    await pi.sessions.get({sessionId: info.id});
    // A host of this session whose generation is not the running one's, as one replaced since would be.
    const stale = await server.connectClient({kind: "worker", sessionId: info.id, generation: 0});
    const reporter = expectGranted(await stale.host.get(SessionStatusService, {}, context), "worker");

    const status = await get(SessionStatusService, {});
    // Chord delivers what a call changed before its answer, so the report's answer means it changed nothing.
    await reporter.report({kind: "activity", activity: "running"}, context);

    expect(status.statuses.value.sessions[info.id]?.activity ?? "idle").toBe("idle");
  });

  it("throws declared contract errors by code, and every other failure as internal", async () => {
    const {get, pi, sessions, owner} = await connect();
    pi.faux.setResponses([fauxAssistantMessage("one")]);
    await sessions.create({id: "errors", message: firstMessage, projectPath: pi.defaultProjectRoot}, context);
    await pi.settled("errors");
    const chat = await get(ChatService, {sessionId: "errors"});

    // A plain error thrown by a checkpoint method is undeclared, so it is internal, never a declared one such as
    // CheckpointConflictError (which would offer to discard changes).
    await expect(chat.redoCheckpoint({}, context)).rejects.toMatchObject({code: "internal", message: "No checkpoint is available to redo."});
    await expect(chat.sendMessage({contentParts: [{text: "x", type: "text"}], modelReference: {...selectedModelReference, id: "missing-model"}}, context)).rejects.toMatchObject({
      code: "internal",
      message: "Selected model is not available.",
    });
    await expect(sessions.rename({sessionId: "errors", title: " "}, context)).rejects.toMatchObject({code: "RenameSessionError", message: "Session title cannot be empty."});
    await expect(owner.get(ChatService, {sessionId: "unknown"}, context, {readyTimeout: 500})).rejects.toThrow("Session not found.");
    expect(await chat.abort(context)).toBeNull();
  });

  it("serves the non-session services: calls return results or tagged errors", async () => {
    const {get, pi} = await connect();
    const folders = await get(FoldersService, {});
    const workspace = await get(WorkspaceService, {});

    const created = await folders.create({path: `${pi.defaultProjectRoot}/made-over-the-wire`}, context);
    expect(created).toEqual({path: `${pi.defaultProjectRoot}/made-over-the-wire`});
    // The default project is a plain folder, not a Git repository.
    await expect(workspace.listBranches({projectPath: pi.defaultProjectRoot}, context)).rejects.toMatchObject({code: "WorkspaceNotARepositoryError"});
    // A member of an error union (`WorkspaceFileError`) keeps its own tag.
    await expect(workspace.readFile({path: "../outside", projectPath: pi.defaultProjectRoot}, context)).rejects.toMatchObject({code: "WorkspaceFileNotFoundError"});
    await expect(workspace.readFile({path: 1} as never, context)).rejects.toMatchObject({code: "invalid", reason: "args"});
  });

  describe("terminals", () => {
    const originalShell = process.env.SHELL;
    beforeEach(() => {
      process.env.SHELL = testShell;
    });
    afterEach(() => {
      if (originalShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = originalShell;
    });

    it("sends a terminal's output only over its byte channel, and its listing to every client", async () => {
      const {get, pi, server} = await connect();
      const workspace = await get(WorkspaceService, {});
      // A second window: it follows the list of terminals but never shows this one.
      const other = await server.connectClient();
      const otherWorkspace = await get(WorkspaceService, {}, other.host as typeof server.client);

      await pi.operations.create({id: "s", projectPath: pi.defaultProjectRoot});
      expect(await workspace.openTerminal({cols: 80, cwd: pi.defaultProjectRoot, id: "wire-terminal", rows: 24, sessionId: "s"}, context)).toMatchObject({
        id: "wire-terminal",
        number: 1,
      });
      await waitUntil(() => expect(otherWorkspace.terminals.value.terminals["wire-terminal"]).toMatchObject({sessionId: "s"}));

      const terminal = await get(TerminalService, {terminalId: "wire-terminal"});
      const {token} = await terminal.channel(context);
      expect(await server.serverHost.terminals.admit(token)).toEqual({kind: "admitted"});
      const viewer = new TestViewer();
      await server.serverHost.terminals.connect(token, viewer.socket);
      viewer.type(shellCommand("echo WIRE_$((20+1))", "node -p \"'WIRE_' + (20+1)\""));
      await waitUntil(async () => expect(await viewer.text()).toContain("WIRE_21"), {timeoutMs: 5_000});

      const decoded = (frames: readonly Uint8Array[]) => frames.map((frame) => new TextDecoder().decode(frame)).join("\n");
      expect(decoded(other.received)).not.toContain("WIRE_21");
      expect(JSON.stringify(otherWorkspace.terminals.value)).not.toContain("WIRE_21");
    });

    it("refuses a byte channel for a closed terminal and closes the open one", async () => {
      const {get, pi, server} = await connect();
      const workspace = await get(WorkspaceService, {});
      await pi.operations.create({id: "s", projectPath: pi.defaultProjectRoot});
      await workspace.openTerminal({cols: 80, cwd: pi.defaultProjectRoot, id: "closing", rows: 24, sessionId: "s"}, context);
      const terminal = await get(TerminalService, {terminalId: "closing"});
      const viewer = new TestViewer();
      await server.serverHost.terminals.connect((await terminal.channel(context)).token, viewer.socket);
      await waitUntil(() => expect(viewer.resets).toBe(1));
      const {token} = await terminal.channel(context);

      expect(await workspace.closeTerminal({id: "closing"}, context)).toBeNull();
      expect(viewer.closedWith).toBe(TERMINAL_CLOSED_CODE);
      expect(await server.serverHost.terminals.admit(token)).toMatchObject({kind: "refused"});
      await expect(terminal.resize({cols: 10, rows: 10}, context)).rejects.toMatchObject({code: "TerminalNotFoundError"});
    });

    it("fails to hold an unknown terminal", async () => {
      const {owner} = await connect();
      await expect(owner.get(TerminalService, {terminalId: "missing"}, context, {readyTimeout: 500})).rejects.toThrow("Terminal not found.");
    });
  });
});
