import type {ChordStore} from "@earendil-works/chord";
import {createHost, defineDocument, defineFacet, local, map, str} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";

// When each migration finished, by name; later starts skip what is here.
const CompletedDoc = defineDocument("completed", {version: 1, schema: map(str()), initial: () => ({}), persist: true, checkpointWhen: () => true});
const MigrationsData = local("supernova.data.migrations", {version: 1, params: {}, members: {}});

/** Reads, then optionally changes, the completed migrations on a host of `store` of its own. */
export async function withCompleted<T>(store: ChordStore, fn: (completed: Readonly<Record<string, string>>, mark: (name: string) => Promise<void>) => Promise<T>): Promise<T> {
  let outcome: {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: unknown} | undefined;
  const facet = defineFacet<RuntimePrincipal>((host) =>
    host.serve(MigrationsData, (_params, self) => {
      const doc = self.document(CompletedDoc);
      self.open(
        async () => {
          try {
            const mark = async (name: string) => void (await self.tx(async (tx) => void ((await tx.draft(doc))[name] = new Date().toISOString()), context));
            outcome = {ok: true, value: await fn(doc.value, mark)};
          } catch (error) {
            outcome = {ok: false, error};
          }
          return null;
        },
        () => undefined
      );
      return {};
    })
  );
  const host = createHost<RuntimePrincipal>({principal: {kind: "server"}, store, onError: () => undefined});
  try {
    const report = await host.load([{name: "@supernova/migrations", facet}], context);
    if (report.failed.length > 0) throw report.failed[0]!.error;
    (await host.get(MigrationsData, {}, context)).release();
  } finally {
    await host.close(context);
  }
  if (!outcome) throw new Error("The migration could not open its record.");
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
