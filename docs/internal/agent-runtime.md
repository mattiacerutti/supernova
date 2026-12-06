# Agent runtime

Conventions for `packages/agent-runtime`. See [Coding standards](coding-standards.md) for shared TypeScript rules and [Web](web.md) for the client-side counterpart; the two packages follow the same feature-first shape.

## Boundaries

Chord creates and wires the backend: every feature is a facet that serves objects, and objects reach each other with `self.get` and `ctx.get` (Chord's design, `.context/pi/packages/chord/docs/design.md` §6, §7, §16). A class with state or a native resource stays a class, opened by exactly one object with `self.open`; the object's members forward to it. Nothing constructs feature classes by hand, and no facet receives instances.

```
src/
  index.ts       the package entry: startServerHost
  hosts/         starts the server's host and each session's, and gives them the per-process instances
  migrations/    one-time moves of user data, run before any host, one folder each
  features/      what Supernova does, one folder per feature, each with its Chord objects
  lib/           code that knows no feature's domain; lib/chord/ for Chord helpers
```

Each layer imports only the ones after it: `hosts` → `migrations` → `features` → `lib`. A feature reaches another feature only through its `contract.ts`, and the hosts only through `hosts/contract.ts`. ESLint enforces all of it. Keep each operation in the feature that owns the user action, not in a host-level workflow factory.

## Hosts

- `server.ts` locks the data root (`supernova.lock`, so one server runs on it), opens the server's store, runs the migrations before any host, creates the per-process instances and the session hosts, then loads its own facet and every feature's. Closing it closes the session hosts, then the server host, which closes every object and so every class an object opened, then the store, then the lock.
- `session.ts` (`SessionHosts`) keeps one Chord host per session over its own store: opens the store and starts the host on the first hold routed to it, stamps its worker principal and generation, and releases both, the host first. No idle eviction: accepted work belongs to the session, not to whoever holds it. It routes before the server host loads, as Chord requires.
- `contract.ts` is what the hosts own and features read: `RuntimeConfig` (where sessions and worktrees are stored), `SessionHostsNative` (release a session's host, check a worker's generation) and `InstallationData` (this installation's stable id, created at the first start, which some logins send).
- `facet.ts` serves those, and contributes each per-process instance to its owner's registry: the providers to `ProvidersNative` (providers), the settings files to `SettingsNative` (settings), the checkpoint store, instructions and images to `ChatRuntimeNative` (chat), and Pi extensions to `PiExtensionsNative` (extensions). On a session host it also serves the session's record (`SessionInfo`) and its store (`SessionStoreNative`). These are one per process because every host shares the model runtime, and the checkpoint store's project locks hold only when shared. With one process per session they become per worker.

Shared serializable contracts belong in `@supernova/contracts`. UI and HTTP routing belong outside this package.

## Migrations

`migrations/<name>/` holds one move of user data from an older layout, run by `server.ts` before any host so it is the store's only writer. It may write every feature's tables, which is why it sits above them. A migration records when it is done and is skipped after; it never deletes what it read. `user-data/` is the move from `userdata/agent/` to the stores ([Session runtime](session-runtime.md#the-move-to-stores)).

## Layout

Where a file goes:

- Knows no feature's domain → `lib/`, named for what it does (`file-lock.ts`, `keyed-mutex.ts`, `git-process.ts`), however many callers it has.
- Knows a feature's domain → that feature, even if it looks generic. Code two features need stays with the one whose domain it is, and the other reads it through that feature's `contract.ts`.
- Used by exactly one file → that file.
- Sequences an application operation, including rollback → the owning feature's `operations/`, one file per operation. Accept `(input, deps, ctx)`: `deps` holds the natives its object read, `ctx` reaches other features' objects. Write the steps directly, including Chord calls when needed. Handle wire results explicitly and release acquired references in `finally`; no workflow factory or execution wrapper.

There is no catch-all `shared/`. Establish ownership before adding a new shared stateful layer.

The features:

| Feature      | Owns                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| `sessions`   | The session list, a session's record and lifecycle (create, fork, archive), its status, its worktree                  |
| `chat`       | The conversation in a session: the Durable engine, the system prompt with instructions and skills, checkpoints, tools |
| `providers`  | Models and their providers: the model runtime, `models.json`, the pi.dev catalog, credentials and sign-ins            |
| `settings`   | `settings.json`, read live, and what Settings shows (`ConfigurationService`)                                          |
| `workspace`  | A project's files, Git changes and diffs, and terminals                                                               |
| `folders`    | Choosing and creating a folder to open as a project, and file search for the composer                                 |
| `extensions` | Pi extensions and packages, until Chord plugins replace them                                                          |

## Features

```
features/<name>/
  contract.ts   its local contracts and native registries, and the types other features use from it
  facet.ts      every host.serve of the feature: its Data and State objects, its other local objects, its remote services
  natives/      the classes behind its objects and services, one per file, named for the thing
  lib/          plain helpers, in subfolders named for what they serve (`lib/checkpoints/`, `lib/prompt/`)
  operations/   multi-step work, one (input, deps, ctx) function per file
  tools/        the engine tools the feature contributes, a folder per tool once it has helpers (`tools/web-fetch/`)
```

Nothing else sits at a feature root. Do not name a folder for a library (`durable/`) or for its kind (`helpers/`, `lib/` inside `tools/`): a path should read as what it holds, `chat/lib/prompt/resources.ts` as the chat's prompt resources. Inside a folder, a file's name does not repeat the folder's (`transcript/document.ts`, not `transcript/chat-document.ts`).

**A native** is the class a feature's service calls: `Sessions`, `SessionStatus`, `Chat`, `Terminals`, `Logins`. A service method is a method on it, never a loose function at the feature root. Exactly one `Data` or `State` object opens a stateful native with `self.open` and closes it; nobody else calls `new` on it. The exception is a per-process instance (`Providers`, `SettingsFiles`, `FileCheckpointStore`, `PiExtensions`): `hosts/server.ts` creates it once, and features read it through its owner's registry. A native without state (`Workspace`, `Folders`, which read the disk on each call) is created by the service that uses it. What a native needs but does not own (a converter, a table definition, a parser) goes in `lib/`: `sessions/lib/catalog.ts`, `settings/lib/schema.ts`. The store passes the class what it needs from other objects, as `self.get` references or values read from registries. Methods take the contracts payload, return the contracts result, and throw the contracts error classes directly; no wrapping, no reclassification. Method names drop the feature noun: `sessions.create`, not `sessions.createSession`.

**`Deps`** is an interface naming what the class needs. Narrow another feature's instance with `Pick` (`Pick<PiExtensions, "load">`) so tests construct the class with only the methods it calls. The tripwire: if a feature class's test has to construct another feature to run, the boundary is wrong. Operations intentionally span features and are tested over the real server host.

**State the rest of the app follows** is set by the class on the `self.writable` its object passes in (typed `Published<T>`), never through listeners on the class. Chord refuses a write once the object ended, so a class whose close still produces changes (`Terminals` ending its shells) stops publishing first.

Group a folder once it holds more than about five files, by what the files are for. Treat that as a readability guideline, not a reason to split one coherent concern arbitrarily.

**Naming.** Files are kebab-case. A class is named for what it is, not the layer it sits in: `Chat`, `Terminals`, `Sessions`, with no suffix. Files ending in `-utils`, `-helpers`, `-manager`, `-service` are a smell; the path should carry the domain.

Chord objects carry their kind in their name, in TypeScript and on the wire, so a class and its object never share one, and a remote and a local contract never collide (Chord refuses two of one name on a host). "Store" means only Chord's: a host's SQLite file.

| Kind                                                         | TypeScript          | Chord name                 | Persisted               |
| ------------------------------------------------------------ | ------------------- | -------------------------- | ----------------------- |
| Remote contract, what clients call                           | `SessionsService`   | `supernova.service.<name>` | no                      |
| Local object owning data in its host's store                 | `SessionsData`      | `supernova.data.<name>`    | yes: fixed once written |
| Local object holding host-lifetime state or opening a native | `ChatState`         | `supernova.state.<name>`   | no                      |
| Native registry                                              | `SessionsNative`    | `supernova.native.<name>`  | no                      |
| Any other local object                                       | `SessionOperations` | `supernova.<name>`         | no                      |

- A remote contract lives in `@supernova/contracts` and is served in the feature's `facet.ts`. Renaming one is a version bump.
- A `Data` or `State` object is a local object with empty params, so it lives as long as its host. A `Data` object's name is its data's owner in the store (`"<name>:<table>"`, and its documents): renaming it, or its tables and documents, orphans users' data unless a migration moves it. `tests/integration/hosts/persisted-names.test.ts` pins them. Durable's records in a session's store are owned by `supernova.data.conversations` (`DURABLE_OWNER`), which no object serves.
- A native registry hands a class instance to the other objects on the host: members are JSON, so they reach it with `nativeOf(self, Registry)`. Reference the object that opens it first (`self.get`): that orders the reader's close before the native's.
- Any other local object has no suffix and is named for what it does (`SessionOperations`, `RuntimeConfig`, `SessionInfo`). It exists when there is no other way in: a local object's calls act as the server (`SessionOperations`), or it is start data (`RuntimeConfig`). Never wrap a native in an object only to forward its methods; read the native.
- A facet is a constant named for its feature (`workspaceFacet`). Only the hosts' facets take arguments.

## Errors

Throw declared contract errors when clients need to distinguish a failure; use ordinary errors otherwise. Chord carries a contract error to the client by its code, and anything else as `internal`. List a method's declared errors in its service's `Errors` next to the contract, so clients can read them. Wire representation and tag conventions live in [Contracts](contracts.md#errors).

Throw a contract error where the failure is detected, not by classifying causes later; a checkpoint conflict, for example, is thrown as `CheckpointConflictError` by the shadow repository. See [Checkpoint system](checkpoint-system.md).

## Streams

Anything clients follow over time is owned by a class (`SessionStatus`, `Terminals`, the catalog) inside its `Data` or `State` object, so it outlives every client. A provider login is the exception: `ProvidersService` opens `Logins` itself, so the login ends with the last screen that could answer it. The store passes the class a `self.writable` and exposes it with `self.derive` as a JSON state member; remote objects hand that member on or derive from it. The class sets the whole value; do not edit documents or queue writes. Chord diffs each new value against the last, so a grown string goes out as an append and a grown list as inserts, and a new hold starts from the current value. Do not add a parallel replication protocol.

A derive diffs, so it does not know a string lost its front: a trimmed buffer goes out whole. Keep values whose every change is large out of a derive.

Keep high-volume state separate from summaries. Replicated values must be strict JSON: no `undefined` fields. See [workspace/facet.ts](../../packages/agent-runtime/src/features/workspace/facet.ts) for the serving pattern.

### Terminals

A terminal's output is the one stream that does not go through Chord state: it is bytes, and a slow client must be able to skip it. Chord carries identity and lifetime, and a socket per viewer carries the bytes.

- `Terminals` owns the shell (`TerminalProcess`) and a headless xterm (`TerminalScreen`) that follows every byte, so a viewer that attaches gets the current screen, modes and cursor, then only the output after it. The shell pauses while the screen is behind, so parsing bounds a flood.
- `TerminalService.channel()` gives a one-use token, valid briefly, for `/terminal?token=`. The token belongs to that held object: the object's end closes every socket it admitted, and closing the terminal ends them with `TERMINAL_CLOSED_CODE`. Holds of one terminal share its object, so each call to `channel()` makes its own viewer.
- `TerminalViewer` is one socket's flow control: at most 256 KiB unacknowledged after its latest snapshot. A viewer past that gets no output until its acks catch up, then a fresh snapshot instead of what it missed. Acks go over the socket, since they belong to the viewer, not the shared object.
- The server's screen is the one that answers the program's queries (cursor position, device attributes, modes, colors), once, however many viewers show the terminal, including none or one that fell behind. Viewers report the colors they draw with through `TerminalService.theme`; the last report wins, as with the size, and a program that enabled mode 2031 hears of a scheme change. The browser's xterm consumes the queries it would otherwise answer (`silence-terminal-queries.ts`).
- `apps/server` routes upgrades by path: a `ws` server bound to the HTTP server would refuse every other path's upgrade.

### Serving a feature

A feature's `facet.ts` serves its `Data` and `State` objects and its remote services. Remote members use `method` and `action` from `lib/chord/methods`, which return `null` for a method without a value and log a failure with its cause before rethrowing it, and `forbidden` from `lib/chord/principals` to refuse other principals; keep them thin. State that must survive belongs in a store's class, not in a remote object or a closure.

Keep method bodies direct: assign the new view selection, then refresh it. Avoid higher-order wrappers around a mutation. Separate declarations, subscriptions, and method bindings with blank lines; expand handlers whose control flow would be hidden in a one-liner.

A session host acts with a `worker` principal naming its session and start generation; the server checks that generation against the session hosts before accepting reports.

Accepted session creation, forks and archives are server-owned: `SessionsService` calls `SessionOperations` without the caller's abort signal; a local object's calls act as the server, so the operations reach the session's chat as the server and a browser's cancellation never reaches them. Releasing a session (archive, failed create) suspends its route, closes its host, deletes its checkpoints and forgets its status (`operations/release-session.ts`); its route resolves again only when a hold arrives after the suspension, and the catalog then decides.

The built-in features are facets that ship and update with the app; nothing reloads or removes them while the server runs. Revisit that when a built-in feature must be switched on and off live; do not add plugin machinery in anticipation.

## Pi's libraries

`@earendil-works/pi-durable` runs agents and supplies the coding tools and the image processor; `@earendil-works/pi-ai` supplies providers, sign-in flows, request auth and the built-in models. Each feature uses them directly for its own domain: chat the engine, providers the models. What Supernova took from Pi's application layer lives in the feature that owns it, as Supernova's own code; each such file names the upstream file and commit it came from ([Development](development.md#borrowed-and-ported-pi-code)).

The one exception is Pi extensions and packages, which Chord plugins will replace: `features/extensions/` loads, bridges and updates them, and is the only code that imports `@earendil-works/pi-coding-agent`. Removing them is deleting that feature, `ExtensionsService` and the Settings group, every line marked "Pi extensions" (`Chat`, `SessionHosts.reload`, `Sessions.listModels`, `hosts/`), and `Providers.registerProvider`. `extensions/lib/provider-config.ts` turns a provider in Pi's `registerProvider` format into a pi-ai provider, so the providers feature never sees Pi's format.

The process's models are made before any host, but credentials and the catalog cache are tables of the server's store, which belong to an object of the server's host: `ProvidersData` attaches them to `Providers.stored` (a `StoredModels`, `providers/lib/storage.ts`) once its object is live, and the models forward to it.

`Providers` (`providers/natives/providers.ts`) holds pi-ai's own `Models`, which every feature uses as it is, and builds its providers in layers: pi-ai's built-ins, then those Pi extensions register, then `models.json`, so the user's file always has the last word. `withModelHeaders` adds a model's `models.json` headers in `getAuth`, the one call pi-ai makes for every request.

Values that hold Pi-only types keep the `Pi` prefix (`PiExtensions`) so the reader knows which side of the boundary they are on.

## `features/sessions` and `features/chat`

A session is the container: its record (title, project, worktree, pin), its lifecycle (create, fork, archive) and its status. `sessions` owns it on the server host. The chat is the conversation inside a session: send, abort, compact, checkpoint navigation, and the `ChatDocument` the timeline renders. `chat` owns it on the session's own host. Keep each word to its own thing: what belongs to a session but not its chat (terminals, the worktree, the title) never goes through `chat`, and the chat's document is never called a session. See [Session runtime](session-runtime.md).

The chat has three natives, split by who writes:

- `SessionFile` owns the session's file: its Durable harness and our turn checkpoints beside Durable's entries. It is their only writer, and each public method is one whole action: `send` (captures the before-turn checkpoint, places the message as its turn's entry and records the checkpoint), `compact`, `stop`, `navigate` (undo, redo and revert: restores the workspace, then moves to a conversation that ends at the shown turns), `recordAfterTurnCheckpoints`, `forkSeed` and `seed`.
- `Transcript` reads what the timeline shows and writes nothing. It `follow`s the state with Durable's view of the current conversation from its newest turns and the drawer's first page of undone turns, reads the context usage at the conversation's end (`contextUsage`), and older pages from storage (`loadHistory`). `SessionFile` creates it with a read-only harness.
- `Chat` is the user's commands: each is one `SessionFile` action plus what lies outside the file (the busy guard, the title, message preparation, extensions, reports to the server).

Keep workspace recovery in `FileCheckpointStore` and `chat/lib/checkpoints/` (`SessionFile` calls it), the session's persisted state and its reads in `chat/lib/storage/`, and the engine's tools in `chat/tools/`. Native engine tools do not go through the old-SDK bridge. Undo, redo, and revert must share the restore-then-show path; see [Checkpoint system](checkpoint-system.md).

## Testing

See [Testing](testing.md).

- Tests mirror `src` under `tests/unit` (pure functions only) and `tests/integration` (everything with a dependency). Fixtures live in `tests/support`, named for what they build.
- Cover runtime behavior, failure handling, stream and session lifecycle, persistence, emitted events, and cleanup.
