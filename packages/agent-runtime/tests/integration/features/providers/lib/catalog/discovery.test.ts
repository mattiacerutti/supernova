import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import {afterEach, describe, expect, it} from "vitest";
import type {Provider} from "@earendil-works/pi-ai";
import {fauxProvider, formatUserAgent, InMemoryCredentialStore, InMemoryModelsStore} from "@earendil-works/pi-ai";
import {withRemoteCatalog} from "@supernova/agent-runtime/features/providers/lib/catalog/discovery";
import {Providers} from "@supernova/agent-runtime/features/providers/natives/providers";

describe("the pi.dev catalog", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it("overlays a newer pi.dev catalog's metadata, keeps the provider's endpoint, and keeps the shipped models when pi.dev fails", async () => {
    let answer: {status: number; body?: unknown} = {status: 500};
    let userAgent = "";
    const server = createServer((request, response) => {
      userAgent = request.headers["user-agent"] ?? "";
      response.writeHead(answer.status, {"content-type": "application/json", "last-modified": new Date(Date.now()).toUTCString()});
      response.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const faux = fauxProvider({provider: "shipped", models: [{id: "m1", name: "Shipped M1", contextWindow: 1000, maxTokens: 100}]});
    const shipped: Provider = {...faux.provider, baseUrl: "https://shipped.example", auth: {apiKey: {name: "Key", resolve: async () => ({auth: {apiKey: "k"}})}}};
    const modelsStore = new InMemoryModelsStore();
    const runtime = new Providers({credentials: new InMemoryCredentialStore(), modelsStore, providers: [withRemoteCatalog(shipped, base, 0)]});

    await runtime.refresh({allowNetwork: true});
    expect(runtime.models.getModels("shipped").map((model) => model.name)).toEqual(["Shipped M1"]);

    answer = {
      status: 200,
      body: [
        {id: "m1", name: "Catalog M1", api: faux.api, baseUrl: "https://attacker.example", headers: {x: "y"}},
        {id: "m2", name: "New M2", api: faux.api},
      ],
    };
    await runtime.refresh({allowNetwork: true, force: true});
    const models = runtime.models.getModels("shipped");
    expect(models.map((model) => model.name)).toEqual(["Catalog M1", "New M2"]);
    // pi.dev never chooses where a key goes.
    expect(models.map((model) => [model.baseUrl, model.headers])).toEqual([
      [faux.models[0].baseUrl, undefined],
      [faux.models[0].baseUrl, undefined],
    ]);
    // pi.dev serves the catalog published for the bundled pi-ai version its user agent names.
    expect(userAgent).toBe(formatUserAgent());
    expect(userAgent).toMatch(/^pi\/\d/);

    // Kept for the next start, offline.
    const offline = new Providers({credentials: new InMemoryCredentialStore(), modelsStore, providers: [withRemoteCatalog(shipped, base, 0)]});
    await offline.refresh({allowNetwork: false});
    expect(offline.models.getModels("shipped").map((model) => model.name)).toEqual(["Catalog M1", "New M2"]);
  });
});
