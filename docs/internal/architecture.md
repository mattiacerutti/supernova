# Architecture

Supernova runs agents on Pi's libraries: `@earendil-works/pi-durable` for execution and coding tools, `@earendil-works/pi-ai` for providers, sign-in, and models. Settings, `models.json`, the pi.dev catalog, and skill discovery are Supernova's own, some borrowed from Pi's coding agent. Only Pi extensions still load through it.

## Ownership

- `apps/server` owns native capabilities: runtime composition, workspace filesystem access, subprocesses, shell and Git, credentials, sessions, and API/WebSocket routing. It never hosts or bundles the UI.
- `packages/agent-runtime` is the Node-only runtime, composed once by the server ([Agent runtime](agent-runtime.md)).
- `packages/web` is an independently hosted client. It reaches the server only through its APIs and cannot assume local filesystem or native access ([Web](web.md)).
- `packages/contracts` defines what crosses the wire and owns no runtime resources ([Contracts](contracts.md)).
- `apps/desktop` is the Electron shell: bundled renderer, OS integration, and a local API child. It owns no runtime logic.

Clients talk to the runtime through Chord over WebSocket (`/ws`). Commands and reads are methods; changing state is a document that starts with a snapshot and continues with deltas. Holding a document observes work but does not own its lifetime. The server is one Chord host, and each session runs in its own in-process host reached through the server's route. Terminal bytes go over their own socket, `/terminal`, admitted only with a token from `/ws`; a proxy that carries `/ws` must carry `/terminal` too.

**The socket has no authentication.** Every client acts as the owner, so the server must be reachable only by its owner. Remote-capable does not mean safe to expose publicly or on an untrusted network.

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

Remote and LAN operations happen on the machine running `apps/server`, not the one running the browser. New features must preserve that even when developed locally.

The server runs on Node everywhere (tsx in development, the bundle in production, Electron's Node in desktop). Bun is the package manager, script runner, and bundler only. Native dependencies such as the PTY module must be packaged for the target platform and architecture, not merely the build host.

## Data root

One server owns one data root: `SUPERNOVA_HOME`, else `~/.supernova` (`bun run dev:server` uses `~/.supernova-dev`). The server takes an exclusive lock on `<root>/supernova.lock` before opening anything, so a second server on the same root refuses to start; the OS releases the lock when a server dies.

```text
<root>/
  settings.json  models.json       the user's files
  server/store.sqlite              the server host's store: session catalog, credentials, model catalogs
  sessions/<id>/store.sqlite       one session host's store: its Durable records
  checkpoints/  worktrees/         shadow repositories and Git worktrees
```

Everything Supernova writes lives in Chord stores, one per host; everything the user edits is a file. A store is opened before its host and closed after it, by composition; nothing else opens it. Credentials share the server's store, so stores are created private (directories `0700`, files `0600`). The layout before stores, `<root>/userdata/agent/`, is migrated at first start ([Session runtime](session-runtime.md#the-move-to-stores)).

## Choosing where a setting belongs

Choose by who owns the change, not by whether it appears on a Settings screen.

- **`settings.json`** is for user-authored runtime configuration, such as model defaults, retries and shell selection. Use it when editing a file is sufficient to apply the change. Allow project overrides only where a project should control the behavior.
- **The server's Chord store** is for application-managed policy shared across clients, especially when changes require a preview or confirmation. Apply changes through a typed operation owned by the feature. Never let a project file authorize deletion of user data.
- **Client storage** is for preferences specific to one browser or desktop app, such as appearance or the initial state of a checkbox. A local default must not authorize unattended server work.

Keep one source of truth for each setting. Execution and recovery guarantees live in [Session runtime](session-runtime.md); workspace snapshot guarantees in [Checkpoint system](checkpoint-system.md).
