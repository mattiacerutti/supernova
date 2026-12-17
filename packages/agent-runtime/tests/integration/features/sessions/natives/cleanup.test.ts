import {existsSync, mkdtempSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {afterEach, describe, expect, it, vi} from "vitest";
import {CleanupService, SessionsService} from "@supernova/contracts/services/sessions/services";
import type {CleanupPolicy} from "@supernova/contracts/services/sessions/procedures";
import {cleanupTempDirs} from "@tests/support/async";
import {createPiTestRuntime, waitUntil} from "@tests/support/test-runtime";

const DAY = 86_400_000;
const defaults: CleanupPolicy = {autoArchiveAfterDays: null, autoDeleteAfterDays: null, autoDeleteFrom: "archived", autoDeleteWorktrees: false};

describe("server cleanup policy", () => {
  const dirs: string[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    vi.useRealTimers();
    while (cleanups.length) await cleanups.pop()!();
    cleanupTempDirs(dirs);
  });

  async function open(root?: string) {
    const pi = await createPiTestRuntime(root ? {root} : undefined);
    const service = await pi.server.client.get(CleanupService, {}, context);
    const sessions = await pi.server.client.get(SessionsService, {clientId: "cleanup"}, context);
    cleanups.push(async () => {
      sessions.release();
      service.release();
      await pi.unregister();
    });
    const preview = (revision: number, policy: CleanupPolicy) => service.preview({revision, policy}, context);
    const confirm = ({token}: {token: string}) => service.confirm({token}, context);
    return {pi, sessions, service, preview, confirm};
  }

  it("only applies the reviewed policy, skips newly pinned sessions and expires old previews", async () => {
    const {pi, preview, confirm, sessions} = await open();
    const {
      info: {id},
    } = await pi.createSession();
    const other = await pi.createSession();
    vi.setSystemTime(Date.now() + 2 * DAY);
    const policy = {...defaults, autoArchiveAfterDays: 1} as const;
    const cancelled = await preview(0, policy);
    const selected = await preview(0, policy);
    expect(selected).toMatchObject({archives: 2, deletions: 0, destructive: false});
    await expect(confirm(cancelled)).rejects.toThrow(/preview/);
    await sessions.pin({sessionId: id, pinned: true}, context);
    await confirm(selected);
    expect(await pi.store.record(id)).toMatchObject({pinned: true});
    const archived = await sessions.listArchives({text: "", limit: 10}, context);
    expect(archived.sessions.map((row) => row.id)).toEqual([other.info.id]);
    await expect(preview(0, defaults)).rejects.toThrow(/changed/);
    await expect(confirm(selected)).rejects.toThrow(/preview/);
    await sessions.restore({sessionId: other.info.id}, context);
    await pi.operations.maintain();
    expect(await pi.store.record(other.info.id)).not.toBeNull();
  });

  it("uses archive age even for pinned chats, then catches up on restart without a client", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-policy-"));
    dirs.push(root);
    const {pi, preview, confirm, sessions} = await open(root);
    const {
      info: {id: sessionId, cwd: projectPath},
    } = await pi.createSession();
    await pi.appendConversation(sessionId);
    await sessions.pin({sessionId, pinned: true}, context);
    vi.setSystemTime(Date.now() + 30 * DAY);
    await sessions.archive({projectPath, sessionId}, context);
    const policy = {...defaults, autoDeleteAfterDays: 7} as const;
    const impact = await preview(0, policy);
    expect(impact).toMatchObject({deletions: 0, destructive: true});
    await confirm(impact);
    expect(existsSync(join(pi.sessionStorageRoot, sessionId))).toBe(true);
    await cleanups.pop()!();
    vi.setSystemTime(Date.now() + 8 * DAY);
    const restarted = await open(root);
    await waitUntil(async () => expect(await restarted.pi.store.find(sessionId)).toBeUndefined());
    expect(existsSync(join(pi.sessionStorageRoot, sessionId))).toBe(false);
    await expect(restarted.preview(1, defaults)).resolves.toMatchObject({disabling: true});
  });

  it("finishes an interrupted deletion after restart without removing a new archive", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-delete-"));
    dirs.push(root);
    const {pi} = await open(root);
    const {
      info: {id},
    } = await pi.createSession();
    const {
      info: {id: sessionId, cwd: projectPath},
    } = await pi.createSession();
    await pi.operations.archive({sessionId, projectPath});
    vi.spyOn(pi.checkpointStore, "deleteSession").mockRejectedValueOnce(new Error("Interrupted cleanup"));
    await expect(pi.operations.delete(id)).rejects.toThrow("Interrupted cleanup");
    await cleanups.pop()!();
    const restarted = await open(root);
    await waitUntil(async () => expect(await restarted.pi.store.find(id)).toBeUndefined());
    expect(existsSync(join(pi.sessionStorageRoot, id))).toBe(false);
    expect((await restarted.sessions.listArchives({limit: 10, text: ""}, context)).sessions.map((row) => row.id)).toEqual([sessionId]);
  });

  it("ignores settings.json, requires a preset, and deletes only unpinned unarchived chats on confirmation", async () => {
    const root = mkdtempSync(join(tmpdir(), "supernova-policy-"));
    dirs.push(root);
    const policy = {...defaults, autoDeleteAfterDays: 1, autoDeleteFrom: "unarchived"} as const;
    writeFileSync(join(root, "settings.json"), JSON.stringify({chatCleanup: policy}));
    const {pi, preview, confirm, sessions} = await open(root);
    const {
      info: {id},
    } = await pi.createSession();
    const pinned = await pi.createSession();
    await sessions.pin({sessionId: pinned.info.id, pinned: true}, context);
    await pi.chat.stop(id);
    vi.setSystemTime(Date.now() + 2 * DAY);
    await pi.operations.maintain();
    expect(await pi.store.record(id)).not.toBeNull();
    await expect(preview(0, {...policy, autoDeleteAfterDays: 2 as never})).rejects.toMatchObject({code: "invalid"});
    const impact = await preview(0, policy);
    expect(impact).toMatchObject({deletions: 1, destructive: true});
    expect(await pi.store.record(id)).not.toBeNull();
    await confirm(impact);
    expect(await pi.store.find(id)).toBeUndefined();
    expect(await pi.store.record(pinned.info.id)).not.toBeNull();
  });
});
