# Architecture

Supernova runs agents on Pi's libraries: `@earendil-works/pi-durable` for execution and coding tools, `@earendil-works/pi-ai` for providers, sign-in and models. Settings, `models.json`, the pi.dev catalog and skill discovery are Supernova's, some borrowed from Pi's coding agent ([Development](development.md#borrowed-and-ported-pi-code)); only Pi extensions still load through it, until Chord plugins replace them ([Agent runtime](agent-runtime.md#pis-libraries)). Product direction lives in [Product](product.md); this guide defines ownership across packages.

## Package boundaries

- `apps/server` is the authority for native capabilities: runtime composition, workspace filesystem access, subprocesses, shell/Git, credentials, sessions, and API/WebSocket routing. It never hosts or bundles the UI.
- `packages/agent-runtime` provides the Node-only runtime: feature modules over Pi's libraries, composed once by the server. Keep UI and server routing outside this package. See [Agent runtime](agent-runtime.md).
- `packages/web` is an independently hosted React/Vite client. It communicates through server APIs and cannot assume browser-local filesystem or native access. See [Web](web.md).
- `packages/contracts` defines shared schemas, the Chord remote contracts, and serializable domain types. It owns no runtime resources and remains environment-neutral. See [Contracts](contracts.md).
- `apps/desktop` owns the Electron shell, bundled renderer asset loading, and OS integration. It starts a local API child rather than owning runtime logic.

Bun manages packages and scripts; Turborepo coordinates workspace tasks. The server runs on Node.

Clients talk to the runtime through Chord (`@earendil-works/chord`) over WebSocket. Feature contracts expose commands and reads as methods, and changing state as documents that start with a snapshot and continue with deltas. Keep this remote boundary separate from feature ownership: holding a document observes work but does not own its lifetime. The server is one Chord host; each session runs in its own in-process host, reached through the server's route, so a browser holding a session's `ChatService` talks to that session's host. See [Contracts](contracts.md) for contract conventions and [Agent runtime](agent-runtime.md) for state ownership.

A terminal's bytes go over their own socket, `/terminal`, which admits a connection only with a token its `TerminalService` gave over `/ws` (see [Agent runtime](agent-runtime.md#terminals)). Proxies that carry `/ws` must carry `/terminal` too.

The socket has no authentication: every client acts as the owner, so the server must only be reachable by its owner. Remote-capable does not mean safe to expose publicly or on an untrusted network. Runtime code is plain TypeScript; there is no Effect.

## Runtime modes

```text
Standalone server:
terminal → supernova-server → runtime/filesystem/workspaces (no UI)

Development (turbo run dev):
API on 127.0.0.1:4317 (tsx watch, on Node) + Vite UI host on 127.0.0.1:48371
browser or Electron → Vite UI; WebSocket via the UI host's proxy (browser) or directly (Electron) → API

Desktop:
Electron → bundled API on an OS-assigned port
BrowserWindow → supernova://app → API endpoint supplied by preload
```

UI hosting and API ownership are separate. Remote/LAN operations happen on the machine running `apps/server`, not the machine running the browser. New features must preserve that boundary even when developed locally.

### Server runtime

The server runs on Node everywhere: `tsx watch` runs the source in development, the packaged server runs the bundle with Node, and the desktop app with Electron's Node. Bun is the package manager, script runner, and bundler, not a runtime for the server, so runtime code uses Node's APIs directly: `node:sqlite` (through Chord's stores) and `@lydell/node-pty` for terminals. Don't add Bun-only APIs or runtime switches.

Native dependencies such as the PTY module must be packaged for the target platform and architecture, not merely the build host. Check the server build and desktop packaging scripts when changing them.

### Data root

One server owns one data root: `SUPERNOVA_HOME`, else `~/.supernova` (`bun run dev:server` uses `~/.supernova-dev`). The server takes an exclusive SQLite lock on `<root>/supernova.lock` before it opens anything there, so a second server on the same root refuses to start; the operating system releases the lock when a server dies. Everything Supernova writes lives in Chord stores, one per host; everything the user edits is a file:

```text
<root>/
  settings.json  models.json       the user's files
  server/store.sqlite              the server host's store: the session catalog, credentials, model catalogs
  sessions/<id>/store.sqlite       a session host's store: its Durable records
  checkpoints/  worktrees/         shadow repositories and Git worktrees
```

Each store's owners keep their data apart by name, fixed once written ([Agent runtime](agent-runtime.md#features), naming): in the server's store `supernova.data.sessions` (the catalog), `supernova.data.providers` (credentials, pi.dev's model catalogs), `supernova.data.installation` (the installation id) and `supernova.data.migrations` (which migrations finished); in each session's `supernova.data.conversations` (its Durable records). A store is opened before its host and closed after it, by composition; nothing else opens it. Credentials share the server's store with ordinary data, so stores are created private (directories `0700`, files `0600`). The old layout's folder, kept after the move, still holds its `auth.json`.

The layout before stores kept everything in `<root>/userdata/agent/`, Pi's folder. `migrations/user-data/` moves a production root at its first start, under the lock and before any host; see [Session runtime](session-runtime.md#the-move-to-stores).

For execution and recovery guarantees, see [Session runtime](session-runtime.md). For workspace snapshot and restore guarantees, see [Checkpoint system](checkpoint-system.md).
