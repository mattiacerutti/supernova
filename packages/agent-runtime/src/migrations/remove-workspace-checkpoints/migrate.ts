import {lstatSync, readdirSync, rmdirSync, rmSync} from "node:fs";
import {join} from "node:path";
import type {ChordStore} from "@earendil-works/chord";
import {withCompleted} from "@supernova/agent-runtime/migrations/completed";

const REMOVE_CHECKPOINTS = "remove-workspace-checkpoints";

/** Never follow a redirected legacy folder into a project or another installation. */
function removeCheckpoints(root: string): void {
  const userdata = join(root, "userdata");
  const legacy = join(userdata, "agent");
  for (const dir of [userdata, legacy]) {
    if (lstatSync(dir, {throwIfNoEntry: false})?.isSymbolicLink()) throw new Error(`Cannot remove workspace snapshots through a symlink: ${dir}`);
  }
  for (const dir of [root, legacy]) {
    const path = join(dir, "checkpoints");
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (!stat) continue;
    if (!stat.isDirectory()) throw new Error(`Expected a workspace snapshot directory: ${path}`);
    // Manifests and private Git repositories both live under projects. Leave unrelated siblings alone.
    rmSync(join(path, "projects"), {recursive: true, force: true});
    if (readdirSync(path).length === 0) rmdirSync(path);
  }
}

export async function removeWorkspaceCheckpoints({root, serverStore}: {readonly root: string; readonly serverStore: ChordStore}): Promise<void> {
  await withCompleted(serverStore, async (completed, mark) => {
    if (completed[REMOVE_CHECKPOINTS]) return;
    try {
      removeCheckpoints(root);
      await mark(REMOVE_CHECKPOINTS);
    } catch (error) {
      console.error("[migration] Could not remove workspace snapshots; will retry on next start.", error);
    }
  });
}
