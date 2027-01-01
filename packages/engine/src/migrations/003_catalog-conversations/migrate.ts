import {existsSync, readdirSync} from "node:fs";
import {join} from "node:path";
import type {ChordStore} from "@earendil-works/chord";
import {query} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import {CatalogData} from "@supernova/engine/features/catalog/contract";
import {SessionRows} from "@supernova/engine/features/catalog/persistence/sessions";
import {SessionStateDoc} from "@supernova/engine/features/chat/persistence/state";
import {STORE_FILE} from "@supernova/engine/lib/chord/store";
import {withDurable} from "@supernova/engine/migrations/durable";
import {withTable} from "@supernova/engine/migrations/table";

/** Read only the saved session state. Opening a harness here could resume work in every listed session. */
export async function backfillConversations(root: string, store: ChordStore): Promise<boolean> {
  const sessions = join(root, "sessions");
  const directories = new Set(
    existsSync(sessions)
      ? readdirSync(sessions, {withFileTypes: true})
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      : []
  );
  let complete = true;
  await withTable(store, CatalogData.name, SessionRows, async (table, run) => {
    for await (const row of table.rows(query(SessionRows), context)) {
      const dir = join(sessions, row.id);
      if (!directories.has(row.id) || !existsSync(join(dir, STORE_FILE))) continue;
      const conversation = await withDurable(dir, async (storage) => {
        const doc = await storage.findDocument({kind: SessionStateDoc.definition.kind, scope: {kind: "session"}}, "current", context);
        if (!doc) return;
        const saved = await storage.document(doc.id, "current", context);
        const conversation = saved?.value.conversation;
        if (typeof conversation !== "number" || !Number.isSafeInteger(conversation) || conversation < 1) throw new Error(`Invalid main conversation ID for ${row.id}.`);
        return conversation;
      }).catch((error: unknown) => {
        complete = false;
        console.error(`[migration] Cannot read the main conversation ID for session ${row.id}; will retry on next start.`, error);
      });
      if (conversation !== undefined && conversation !== row.conversation) await run((tx) => tx.put(table, {...row, conversation}));
    }
  });
  return complete;
}
