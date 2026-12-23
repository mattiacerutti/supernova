# Architecture

## Ownership

Design for the browser and server running on different machines. A path selected in the UI is interpreted on the server. Opening a folder, reading credentials, running Git, and starting a shell all happen there.

| Boundary                 | Decisions it owns                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `apps/server`            | CLI, HTTP and WebSocket routing, and composition of the headless runtime. Never host or bundle the UI here.            |
| `packages/agent-runtime` | [Domain behavior](agent-runtime.md), native resources, and integration with Pi's libraries on Node.                    |
| `packages/contracts`     | [Environment-neutral wire definitions](contracts.md). No filesystem, provider, or subprocess access.                   |
| `packages/web`           | [Presentation and client intent](web.md). Reach native capabilities through the server API.                            |
| `apps/desktop`           | Bundled renderer, local API child, and OS integration. Keep execution and workspace behavior identical to the browser. |

If a feature seems to need a desktop-only path to a project file, try the same action from a browser connected to a remote server. Both clients must see and modify the same workspace.

## Hosting and connections

The server composes the runtime once. Chord routes `/ws` calls to the server host and its in-process session hosts. A proxy must also carry `/terminal`. Each [terminal viewer](agent-runtime.md#terminals) gets a token through Chord for the separate byte stream.

**The WebSocket has no authentication.** Every connected client acts as the owner. Restrict access to the owner even behind a proxy or on a LAN. A terminal token does nothing to secure a publicly reachable `/ws`.

## Runtime modes

- The standalone server is headless.
- In development the Vite UI defaults to `127.0.0.1:48371` and proxies browser connections to the API at `127.0.0.1:4317`. Electron connects directly to the API.
- Packaged desktop loads `supernova://app`. Preload supplies the local API's OS-assigned endpoint.

Node runs the server everywhere, including Electron's Node in desktop. Bun manages dependencies, scripts, and bundling. Package native modules such as the PTY for the target platform and architecture.

## Data root

`SUPERNOVA_HOME` overrides the production default of `~/.supernova`. Development uses `~/.supernova-dev` unless explicitly overridden. Follow the [development safeguards](../../AGENTS.md#hazards).

Acquire the exclusive `supernova.lock` before opening data. A second server on the same root must refuse to start. The OS releases the lock when the process dies.

- Keep user-editable settings and models in `settings.json` and `models.json`.
- `server/store.sqlite` holds credentials and catalogs. Each session has a separate `sessions/<id>/store.sqlite`. Create private directories (`0700`) and files (`0600`).
- Host composition owns each store. Open it before the host and close it after the host stops. See [session runtime](session-runtime.md) for execution, recovery, and migrations.
- New Git worktrees live under `worktrees/`. Git records their paths, so preserve existing worktrees at their original locations during layout changes.
