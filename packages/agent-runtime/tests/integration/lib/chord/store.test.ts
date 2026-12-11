import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {createHost, defineFacet, defineDocument, int, local, method, obj} from "@earendil-works/chord";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import type {RuntimePrincipal} from "@supernova/contracts/lib/protocol";
import {openHostStore} from "@supernova/agent-runtime/lib/chord/store";
import {cleanupTempDirs} from "@tests/support/async";

describe("a host's store", () => {
  const dirs: string[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
    cleanupTempDirs(dirs);
  });

  it("keeps a persisted object's data across a restart of the server's host on the same store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sn-persist-"));
    dirs.push(dir);
    const Counter = defineDocument("probe.counter", {version: 1, schema: obj({count: int()}), initial: () => ({count: 0}), persist: true, checkpointWhen: () => true});
    const Probe = local("probe.store", {version: 1, params: {}, members: {bump: method(undefined, int())}});
    const facet = defineFacet<RuntimePrincipal>((host) =>
      host.serve(Probe, (_params, self) => {
        const counter = self.document(Counter);
        return {bump: (call) => self.tx(async (tx) => ++(await tx.draft(counter)).count, call)};
      })
    );
    const start = async () => {
      const store = await openHostStore(dir, ctx);
      const host = createHost<RuntimePrincipal>({principal: {kind: "server"}, store, onError: () => undefined});
      await host.load([{name: "probe", facet}], ctx);
      const probe = await host.get(Probe, {}, ctx);
      return {bump: () => probe.bump(ctx), close: async () => (probe.release(), await host.close(ctx), await store.close(ctx))};
    };

    const first = await start();
    expect(await first.bump()).toBe(1);
    expect(await first.bump()).toBe(2);
    await first.close();
    const second = await start();
    expect(await second.bump()).toBe(3);
    await second.close();
  });
});
