# Agent runtime

Conventions for `packages/agent-runtime`. ESLint enforces the layers (`hosts` → `migrations` → `features` → `lib`), that features reach each other only through `contract.ts`, the feature root and folder names, Node-only APIs, and that only `features/extensions` imports Pi's coding agent.

## Chord owns the wiring

Every feature is a facet that serves objects; objects reach each other with `self.get` and `ctx.get` (Chord's design: `.context/pi/packages/chord/docs/design.md` §6, §7, §16). A class with state or a native resource stays a class, opened by exactly one object with `self.open`, and that object's members forward to it. Nothing constructs feature classes by hand, and no facet receives instances.

- `hosts/` starts the server's host and one host per session, each over its own store, and gives them the per-process instances (`Providers`, `SettingsFiles`, `FileCheckpointStore`, `PiExtensions`). These are per process because every host shares the model runtime, and the checkpoint store's project locks hold only when shared. Session hosts are never evicted for being idle: accepted work belongs to the session, not to whoever holds it.
- `migrations/<name>/` is one move of user data, run before any host so it is the store's only writer. It records when it is done and never deletes what it read.
- `features/<name>/` holds `contract.ts`, `facet.ts`, and only the folders `natives/`, `lib/`, `operations/`, `tools/`.
- `lib/` is code that knows no feature's domain, named for what it does (`file-lock.ts`, `keyed-mutex.ts`).

## Where code goes

- Knows no feature's domain → `lib/`, however many callers it has.
- Knows a feature's domain → that feature, even if it looks generic. Code two features need stays with the one whose domain it is; the other reads it through that feature's `contract.ts`. There is no catch-all `shared/`.
- Used by exactly one file → that file.
- Sequences an application operation, including rollback → the owning feature's `operations/`, one `(input, deps, ctx)` function per file. Write the steps directly, handle wire results explicitly, and release acquired references in `finally`; no workflow factory or execution wrapper.

Paths, names, and subfolders follow [Structure](../../AGENTS.md#structure-is-how-the-code-is-read). Also don't name a folder for a library (`durable/`).

| Feature      | Owns                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `sessions`   | The session list, a session's record and lifecycle (create, fork, archive), its status, its worktree       |
| `chat`       | The conversation in a session: the Durable engine, the prompt, instructions and skills, checkpoints, tools |
| `providers`  | Models and providers: the model runtime, `models.json`, the pi.dev catalog, credentials, sign-ins          |
| `settings`   | `settings.json`, read live, and what Settings shows                                                        |
| `workspace`  | A project's files, Git changes and diffs, terminals                                                        |
| `folders`    | Choosing and creating a folder to open, and file search for the composer                                   |
| `extensions` | Pi extensions and packages, until Chord plugins replace them                                               |

## Natives

A native is the class a feature's service calls (`Sessions`, `Chat`, `Terminals`), named for what it is with no layer suffix. A service method is a method on it, never a loose function. Exactly one `Data` or `State` object opens a stateful native and closes it; a stateless native (`Workspace`, `Folders`) is created by the service that uses it. Methods take the contract payload, return the contract result, and throw contract errors directly, with no wrapping or reclassification. Method names drop the feature noun: `sessions.create`, not `sessions.createSession`.

`Deps` is an interface naming what a class needs. Narrow another feature's instance with `Pick` (`Pick<PiExtensions, "load">`). Tripwire: if a feature class's test has to construct another feature to run, the boundary is wrong.

Other local objects exist only when there is no other way in: a local object's calls act as the server (`SessionOperations`), or it is start data (`RuntimeConfig`). Never wrap a native in an object only to forward its methods; read it through its registry with `nativeOf(self, Registry)`, after `self.get` on the object that opens it so the reader closes first.

### Chord names

Chord objects carry their kind in their name, in TypeScript and on the wire, so a class and its object never share one, and a remote and a local contract never collide (Chord refuses two of one name on a host). "Store" means only Chord's: a host's SQLite file.

| Kind                                                         | TypeScript          | Chord name                 | Persisted               |
| ------------------------------------------------------------ | ------------------- | -------------------------- | ----------------------- |
| Remote contract, what clients call                           | `SessionsService`   | `supernova.service.<name>` | no                      |
| Local object owning data in its host's store                 | `SessionsData`      | `supernova.data.<name>`    | yes: fixed once written |
| Local object holding host-lifetime state or opening a native | `ChatState`         | `supernova.state.<name>`   | no                      |
| Native registry                                              | `SessionsNative`    | `supernova.native.<name>`  | no                      |
| Any other local object                                       | `SessionOperations` | `supernova.<name>`         | no                      |

- A remote contract lives in `@supernova/contracts` and is served in the feature's `facet.ts`. Renaming one is a version bump.
- A `Data` or `State` object has empty params, so it lives as long as its host. A `Data` object's name is its data's owner in the store (`"<name>:<table>"`, and its documents): renaming it, or its tables and documents, orphans users' data unless a migration moves it. `tests/integration/hosts/persisted-names.test.ts` pins them. Durable's records in a session's store are owned by `supernova.data.conversations` (`DURABLE_OWNER`), which no object serves.
- A facet is a constant named for its feature (`workspaceFacet`). Only the hosts' facets take arguments.

## Errors

Throw a declared contract error where the failure is detected, when a client needs to tell it apart (the shadow repository throws `CheckpointConflictError`); throw a plain `Error` otherwise. Don't classify causes later. Wire representation lives in [Contracts](contracts.md#errors).

## State clients follow

Anything clients follow over time is owned by a class inside its `Data` or `State` object, so it outlives every client. The exception is a provider login: `ProvidersService` opens `Logins` itself, so the login ends with the last screen that could answer it. The class sets the whole value on the `self.writable` its object passes in; the object exposes it with `self.derive`. Chord diffs each value against the last, so don't edit documents, queue writes, or add a parallel replication protocol.

- A derive can't see a trimmed front: a trimmed buffer goes out whole. Keep values whose every change is large out of a derive, and keep high-volume state apart from summaries.
- Replicated values are strict JSON, with no `undefined` fields.
- Chord refuses a write once the object ended, so a class whose close still produces changes stops publishing first.

### Terminals

A terminal's output is bytes a slow client must be able to skip, so it bypasses Chord state: Chord carries identity and lifetime, and a socket per viewer (`/terminal`) carries the bytes.

- The server keeps a headless screen that follows every byte. A viewer that attaches gets the current screen, then only later output; a viewer past its unacknowledged window gets a fresh snapshot instead of what it missed. The shell pauses while the screen is behind.
- `TerminalService.channel()` gives a one-use, short-lived token. The held object's end closes every socket it admitted.
- The server's screen alone answers the program's terminal queries, once, however many viewers there are. The browser's xterm swallows the queries it would otherwise answer.

## Serving a feature

A feature's `facet.ts` serves its `Data` and `State` objects and its remote services. Remote members use `method` and `action` from `lib/chord/methods` and `forbidden` from `lib/chord/principals`, and stay thin: state that must survive belongs in a class, not a remote object or a closure. Keep method bodies direct, with no higher-order wrappers around a mutation.

A session host acts as a `worker` principal naming its session and start generation; the server checks the generation before accepting its reports. Accepted creation, forks, and archives are server-owned: `SessionsService` calls `SessionOperations` without the caller's abort signal, so a browser's cancellation never reaches them.

Built-in features ship and update with the app; nothing reloads or removes them while the server runs. Revisit when a built-in feature must switch on and off live; don't add plugin machinery in anticipation.

## Pi's libraries

`pi-durable` runs agents and supplies coding tools and image processing; `pi-ai` supplies providers, sign-in flows, request auth, and the built-in models. Each feature uses them directly for its own domain. What Supernova took from Pi's application layer is its own code, and each such file names the upstream file and commit. Values that hold Pi-only types keep the `Pi` prefix (`PiExtensions`).

Pi extensions are the exception: `features/extensions/` loads, bridges, and updates them, and turns a provider in Pi's `registerProvider` format into a pi-ai provider so `providers` never sees Pi's format. Removing them is deleting that feature, `ExtensionsService` and its Settings group, every line marked "Pi extensions", and `Providers.registerProvider`.

`Providers` builds providers in layers (pi-ai's built-ins, then extensions, then `models.json`), so the user's file has the last word.

## Sessions and chat

A session is the container: its record (title, project, worktree, pin), lifecycle, and status, owned by `sessions` on the server host. The chat is the conversation inside it (send, abort, compact, checkpoint navigation, the `ChatDocument`), owned by `chat` on the session's host. What belongs to a session but not its chat (terminals, the worktree, the title) never goes through `chat`, and the chat's document is never called a session.

Clients always send Stop to `SessionsService.abort`. The server cancels setup until it dispatches the first message, then forwards Stop to the running chat. A late Stop must not open a session host.

The chat's natives split by who writes:

- `SessionFile` and its tasks own writes to the Durable harness and our turn checkpoints. Each public method is one whole action (`send`, `compact`, `stop`, `navigate`, …).
- `Transcript` reads what the timeline shows and writes nothing.
- `Chat` is the user's commands: each is one `SessionFile` action plus what lies outside the file (the title, extensions, reports to the server).

Undo, redo, and revert share `SessionFile.navigate`, the restore-then-show path; see [Checkpoint system](checkpoint-system.md).

Each session command that runs as a Durable task keeps the same shape under `lib/`: `turns/`, `navigation/` and `compaction/` each hold the command's `admission.ts` and, when the command defines its own task, `task.ts`. `lib/active-work.ts` is the busy check every admission runs in its commit.
