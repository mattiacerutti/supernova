# Engine

Supernova's engine owns the domain logic and serves it through Chord. Pi Durable runs the agent inside each session. A feature groups a domain's decisions. A facet connects its objects to the host. A native owns behavior behind those objects. A feature can serve several objects without introducing another feature.

## Where code goes

Start with the invariant. Who can tell whether a change is allowed, and who can make it hold when two callers act at once?

Keep a decision in the feature that owns it, even when another feature needs the result. Choose the [concern](../../AGENTS.md#structure-is-how-the-code-is-read) before following sibling files. A folder of unrelated code gives little guidance about where the next file belongs.

| Within a feature | Responsibility                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `contract.ts`    | What other features can depend on                                                                  |
| `facet.ts`       | Admission, object lookup, reference lifetime and adaptation to the wire                            |
| `natives/`       | Domain concepts, the decisions they own, the invariants they enforce and the resources they manage |
| `operations/`    | Coordinating actions that span several owners                                                      |
| `persistence/`   | Table and document definitions, storage queries and conversions required by the storage format     |
| `lib/`           | Focused computations and transformations whose inputs describe the work                            |

Add only the folders the implementation needs. Keep a small helper with its only caller by default. Reserve the engine-wide `lib/` for code with no feature knowledge, regardless of caller count.

A table declaration can stand alone. Add conversions only when the stored representation differs from the domain value. Reading or modifying a value that happens to be persisted does not make an operation persistence logic. Keep decisions about which writes are allowed with the owner that can enforce them.

Imagine the same domain backed by different storage. Ordering rules, eligibility decisions and presentation usually survive that change. Keep them with the concern they serve.

## Natives

Read a native's public methods together. Each should express a meaningful action or observation. A caller should be able to ask for the outcome without knowing the sequence of field changes or callbacks that produces it. Name the class for the domain concept. Omit layer suffixes and avoid repeating the receiver's name in its methods.

### Choosing between a method, a function, and another object

- **Keep a decision on its owner.** Ask which concept the operation changes and who can keep that change valid. An object can supply information or impose a constraint without owning the operation. Convenient access to dependencies alone does not establish ownership. Let the owner perform the transition and handle failure. Use a private method when a step needs a name and access to that state.
- **Extract a function when the inputs tell the story.** Computing a page boundary from entries or updating a supplied draft can stand alone. Local mutation is fine. If you have to pass the owner's fields, flags, and callbacks so the function can run the owner's business logic, reconsider the extraction. Bundling those arguments in a dependency object leaves the coupling intact.
- **Introduce a class for a concept with its own responsibilities.** A resource that needs opening, cancellation, and cleanup often qualifies. A stateless object can still represent a particular resource. If the only connection between methods is that they use the same dependencies, try independent functions. Before splitting a native, check that each object would have a useful interface and could protect its own invariants.

Give a native the capabilities its job requires. A `Deps` interface can make collaborators easy to see. Use `Pick` when a narrower dependency clarifies what the native relies on. If testing one class means constructing another feature, check whether the dependency is wider than the work requires.

### State and lifecycle

Before adding a flag, identify which combinations are valid. Independent facts can stay independent. When several flags describe mutually exclusive phases, represent the phase once and keep phase-specific data with it. If Pi or Chord already owns that lifecycle, derive from it.

Look for sequences every caller has to repeat. If callers must remember which subscription goes with which resource and release both in order, consider returning a single handle that owns cleanup.

A callback is useful when the receiver needs to report an outcome it doesn't own. When several callbacks let the caller drive an object's internal transitions, move the sequence back behind a meaningful method. Check who can still call back after cancellation or close.

### Operations across objects

Some actions have no single native that can complete them. Creating a session can involve a Git worktree, a catalog entry, and placement of a first message. Each owner protects its own state. The application operation decides the order and what to undo if a later step fails.

Put that coordination in the owning feature's `operations/`, one function per operation. Follow the local `(input, deps, ctx)` order, omitting arguments the operation doesn't need. Write the steps directly. Handle wire results at the boundary, undo acquired resources in reverse order, and preserve the original error if cleanup fails. A cancelled operation may have to wait for an external step to finish before it knows what to remove.

Keep a decision about one object's private state with that object. The number of awaits or lines in a method is a poor reason to create a workflow.

## Chord owns the wiring

Hosts compose the server and each session over separate stores. Process-wide dependencies such as the model runtime are shared. Built-in features live for the process. Only host facets take arguments. Declare each feature facet as a constant and resolve dependencies through Chord.

- Use `self.get` for a dependency of the serving object and `ctx.get` for a call-scoped lookup. Respect the caller's authority. Release references you acquire and own explicitly in `finally`.
- Choose the lifetime before opening a native. Give persistent data or host-lifetime state a single `Data` or `State` owner with empty params. Use `self.open` to pair acquisition and cleanup. A service can construct a stateless native or own resources that should end with the last holder.
- When reading another native through `nativeOf(self, Registry)`, establish the dependency on its owner first so the reader closes first. Don't add a second local object solely to forward methods. A separate local object can be justified by startup data or the need to act under server authority.

### Chord names

Keep class, registry, local object, and remote contract names distinct. Chord rejects two objects with the same name on a host. Reserve “store” here for the host's SQLite file.

| Kind                    | TypeScript naming | Chord name                 |
| ----------------------- | ----------------- | -------------------------- |
| Remote contract         | `<Name>Service`   | `supernova.service.<name>` |
| Owner of persisted data | `<Name>Data`      | `supernova.data.<name>`    |
| Host-lifetime state     | `<Name>State`     | `supernova.state.<name>`   |
| Native registry         | `<Name>Native`    | `supernova.native.<name>`  |
| Other local object      | Name its role     | `supernova.<name>`         |

Keep persisted Chord names stable when renaming TypeScript symbols. Changing a data owner can orphan tables and documents. Follow [persistence changes](session-runtime.md#persistence-changes). Remote names follow [wire compatibility](contracts.md#compatibility).

## Serving a feature

Ask what would still have to happen if a caller invoked the action without Chord. Those decisions belong on the native or in the cross-object operation. The facet decides who may invoke it, how to hold the reference and which representation may cross the [wire](contracts.md#remote-contracts). For example, the domain decides how settings merge. The facet exposes only the fields its caller may read.

Use the shared Chord `method` and `action` helpers and reject unauthorized principals with `forbidden`. When the contract already expresses the native's action, forward it directly. Avoid another wrapper around each mutation.

Throw [declared errors](contracts.md#errors) where the failure is detected. Preserve their identity when forwarding. Translate only when crossing into a different failure domain.

## State clients follow

Choose who must keep the work alive when the last screen disappears. Accepted session work survives every viewer. An interactive login can end with the last screen able to answer it.

- When the native owns a value, publish the whole value through `self.writable` and expose it with `self.derive`. When Chord or Durable already owns a live view, follow it directly. A second writable copy can fall behind and publish an older revision.
- Let Chord compute deltas. Send strict JSON and omit undefined fields. Stop publishing before closing an object whose cleanup can still produce changes.
- Keep high-volume content separate from summaries. Trimming a buffer from the front can send it whole again. When changing a stream, inspect the edits a subscriber receives. A correct final document can hide a full transcript sent on every partial.

### Terminals

Chord owns identity and lifetime. Output travels on a byte socket per viewer so slow clients can skip bytes. Each viewer redeems a one-use, short-lived token. Ending the held object closes every socket it admitted.

The server's headless screen follows every byte. Pause the shell when the screen falls behind. Only that screen answers terminal queries, once across all viewers. Suppress the browser's xterm replies. Give new viewers the current screen followed by later output. Replace a slow viewer's backlog with a fresh snapshot once it exceeds the unacknowledged window.

## Pi's libraries

Use `pi-durable` for execution, coding tools, and image processing. Use `pi-ai` for models, providers, sign-in, and request authentication. Apply extension providers over built-ins and `models.json` last so the user has the final say.

Only the extensions feature loads Pi's coding agent. Convert extension provider registrations there so the provider domain deals with pi-ai's format. Keep the `Pi` prefix on values holding Pi-only types. Supernova owns code ported from the application layer. Record its upstream file and commit or version for the [next upgrade](../../.agents/skills/upgrade-pi/SKILL.md).

## Sessions and chat

The server manages a session as a project record with a lifecycle, title, worktree, pin, and status. The session host owns execution across its conversations. The catalog tells a client which conversation is main. A rename belongs to the catalog even if the user initiates it from a chat screen.

Keep one writer for the Durable harness and turn records. Each transcript reads one conversation. The session owns extension calls and reports to the server. See [session runtime](session-runtime.md) for admission, cancellation, and recovery.
