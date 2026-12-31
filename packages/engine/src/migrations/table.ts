import type {Columns, ChordStore, Table, TableDefinition, Tx} from "@earendil-works/chord";
import {createHost, defineFacet, local} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as context} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";

type Run = <R>(fn: (tx: Tx) => R | Promise<R>) => Promise<R>;

/** Rows are written under `owner`, the server object's type name, so that object finds them once the server starts. */
export async function withTable<C extends Columns, K extends readonly string[], T>(
  store: ChordStore,
  owner: string,
  definition: TableDefinition<C, K>,
  fn: (table: Table<C, K>, run: Run) => Promise<T>
): Promise<T> {
  const Owner = local(owner, {version: 1, params: {}, members: {}});
  let outcome: {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: unknown} | undefined;
  const facet = defineFacet<RuntimePrincipal>((host) =>
    host.serve(Owner, (_params, self) => {
      const table = self.table(definition);
      self.open(
        async () => {
          try {
            outcome = {ok: true, value: await fn(table, (run) => self.tx(run, context))};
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
  const errors: unknown[] = [];
  const host = createHost<RuntimePrincipal>({principal: {kind: "server"}, store, onError: (error) => errors.push(error)});
  try {
    const report = await host.load([{name: "@supernova/migration", facet}], context);
    if (report.failed.length > 0) throw report.failed[0]!.error;
    // A host-lifetime object starts with the host; this waits for it.
    (await host.get(Owner, {}, context)).release();
  } finally {
    await host.close(context);
  }
  if (!outcome) throw errors[0] ?? new Error(`The migration could not open ${owner}.`);
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
