import type {ChordStore} from "@earendil-works/chord";
import {removeWorkspaceCheckpoints} from "@supernova/engine/migrations/001_remove-workspace-checkpoints/migrate";
import {migrateUserData} from "@supernova/engine/migrations/002_user-data/migrate";
import {backfillConversations} from "@supernova/engine/migrations/003_catalog-conversations/migrate";
import {withCompleted} from "@supernova/engine/migrations/completed";

// These keys are persisted independently of the folder names.
const CHECKPOINTS = "remove-workspace-checkpoints";
const USER_DATA = "user-data";
const CONVERSATIONS = "catalog-positions";

/** Run under the data root lock, before the server host attaches to the store. */
export async function runMigrations(root: string, serverStore: ChordStore): Promise<void> {
  const completed = await withCompleted(serverStore, async (names) => names);
  const mark = (name: string) => withCompleted(serverStore, (_, write) => write(name));

  if (!completed[CHECKPOINTS]) {
    try {
      removeWorkspaceCheckpoints(root);
      await mark(CHECKPOINTS);
    } catch (error) {
      console.error("[migration] Could not remove workspace snapshots; will retry on next start.", error);
    }
  }

  const imported = completed[USER_DATA] ? undefined : await migrateUserData({root, serverStore});
  if (imported) {
    console.info(`[migration] ${JSON.stringify(imported)}`);
    for (const failed of imported.sessions.failed) console.error(`[migration] Session ${failed.id} keeps its old file: ${failed.error}`);
    if (!imported.sessions.failed.length) await mark(USER_DATA);
  }

  // Backfill the sessions already imported, but retry if more may arrive on the next start.
  if (!completed[CONVERSATIONS]) {
    const complete = await backfillConversations(root, serverStore);
    if (complete && !imported?.sessions.failed.length) await mark(CONVERSATIONS);
  }
}
