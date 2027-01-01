# Supernova

Supernova is a fast, minimal desktop app for coding agents, built on Pi Durable. We care about the details people encounter hundreds of times a day. Switching sessions, interrupting an agent, or scrolling back through a live response should feel immediate and predictable.

The Node server owns execution, credentials, sessions, and workspace access. All paths refer to its machine. Browser and Electron clients control it over Chord. Desktop is a shell.

## What we care about

- **Minimal by choice.** A feature must improve a real agentic coding workflow enough to justify its concepts, interface weight, and maintenance. Keep engineering judgment with the developer. Resist adding a setting for every preference.
- **Small systems.** Stop at the first option that meets the requirement. Consider no change, existing code, the platform, then an installed dependency before writing new code. Avoid speculative options, wrappers, and single-use abstractions.
- **Correctness before convenience.** Preserve work and surface failures through partial streams, reconnects, and restarts. Never simplify away recovery, trust-boundary validation, security, or accessibility.
- **Speed is a feature.** Judge rendering, network, and runtime costs on long sessions with dense timelines and rapid streams.
- **Polish is part of the work.** Include keyboard interaction, scrolling, spacing, transitions, loading, and failure states in the feature.
- **Build on Pi's libraries.** Leave provider specifics and execution to Pi. Supernova owns its data, settings, instructions, skills, system prompt, and product decisions.

## Choosing an implementation

Match the investigation to the consequences. Follow an established local pattern for a local change. For a new public method, a new owner of state, or an operation spanning features, trace a real caller through to the decision first.

**Design the object before adding the method.** Read the proposed calls alongside the existing ones. You should be able to tell what an object represents from the actions you can take on it. Look for an equivalent action on this object and its neighbors. Try the call in a real caller. Prefer a named option for a small variation of the same action.

When several operations describe a concept of their own, prefer giving it its own interface. A recurring noun in method names can suggest a better receiver. Sharing state, dependencies or a lifetime alone does not make the actions belong together.

**Keep business logic together.** A class can own a concept, its rules, and its lifetime. A function can transform or update the data it receives. State alone doesn't require a class. If extracting a function means passing it most of an object's fields and callbacks, try a private method first.

**Keep decisions with their owner.** If the caller has to coordinate steps, remember which arguments go together, or keep two copies in sync, look for a better boundary. When two callers rely on the same fact, trace what each sees if it changes or becomes unavailable. Where is that policy decided? Before merging apparently duplicate checks, ask what each protects. A fact checked before an await can change before commit.

Improve a small design flaw in the path you're changing when you can verify the fix locally. Leave unrelated issues alone. If a sound solution requires a wider redesign, explain the trade-off and propose the smallest coherent change before expanding scope. Don't quietly add a second implementation to get around the first.

## Structure is how the code is read

We navigate and review by the tree. A misplaced file or vague name is a defect even when the code works. Decide the path before writing the file.

- **The path reads as a sentence.** In `features/chat/lib/prompt/skills.ts` every segment adds meaning. The folders carry the context. Keep names short and avoid repeated prefixes and catch-alls like `utils`, `helpers`, `common`, `misc`, or `data`.
- **Group by concern.** A folder of unrelated files is wrong at any size. If you encounter one, put your file in the right subfolder and flag the existing problem. Ask before reorganizing unrelated code.
- **One recognizable shape.** Check siblings before adding a file. Match the structure of other features and use the same subfolder name for a concern across `api/`, `components/`, `lib/`, and `stores/`.

## Hazards

- `~/.supernova` is the user's real data. Never point a server or test at it. Develop with `~/.supernova-dev` or an isolated `SUPERNOVA_HOME`. One server per data root.
- Never use live sessions, credentials, or workspace state as fixtures. Don't restart or kill processes you didn't start.
- The WebSocket has no authentication. Keep the server reachable only by its owner.
- Persisted Chord names (`supernova.data.*`), tables, and documents are on users' disks. Renaming one requires a [migration](docs/internal/session-runtime.md#persistence-changes).

## Read what the task needs

Before editing, read each relevant guide below in full. Follow links across layers when the change crosses them. Headings and keyword searches alone can miss decisions that apply to the task.

| When working on…                              | Read                                                               |
| --------------------------------------------- | ------------------------------------------------------------------ |
| Package ownership, hosting, data root         | [Architecture](docs/internal/architecture.md)                      |
| Objects, natives, facets, Pi integration      | [Engine](docs/internal/engine.md)                                  |
| Wire APIs, permissions, errors, compatibility | [Contracts](docs/internal/contracts.md)                            |
| Sessions, streaming, persistence, recovery    | [Session runtime](docs/internal/session-runtime.md)                |
| React, design, client state, server access    | [Web](docs/internal/web.md)                                        |
| Timeline, composer or drawer sizing           | [Reading position](docs/internal/web.md#timeline-reading-position) |
| Publishing releases                           | [Release](docs/internal/release.md)                                |
| Changing desktop artwork                      | [Icons](docs/internal/icons.md)                                    |
| Writing or moving docs                        | [Documentation](docs/internal/documentation.md)                    |

Check `.context/` first when comparing projects, including `.context/pi`. If a rule here conflicts with the task, explain the conflict and get confirmation before breaking it.

## Tests

Every behavior change ships with a test at the **outermost layer that can observe it**. Fake only the model. Read the [testing skill](.agents/skills/testing/SKILL.md) before writing tests.

- Cover the main flow and every visible failure in behavior E2E.
- Exercise races, injected failures, recovery, and migrations through the real server host. Hold the racing step open instead of sleeping.
- Reserve unit tests for pure functions.

For a bug, run the regression test against the broken behavior when possible. If it already passes, check whether it observes the outcome that was lost. Assert persistence by reading back what was committed.

## Comments

Explain the decision, invariant, external quirk, or source of ported code. Most declarations need no comment. Use one or two lines, `/** */` above declarations and `//` inside bodies. Say what would resolve a TODO. Fix stale comments. If code breaks a documented safety guarantee, fix the code or ask.

## Before you report done

For substantial features and refactors, or changes to public interfaces, ownership or feature boundaries, delegate an independent design review to a fresh subagent using the [review-design skill](.agents/skills/review-design/SKILL.md).

Resolve supported findings before reporting completion. Skip this review for routine local changes.

For every change

- Check the paths of new or moved files and the comments on changed code.
- Run commands with Bun from the repository root. Start with affected tests and broaden for shared boundaries. The full unit and integration suite (`bun run test`) needs `fd` on `PATH` for file search. Run `bun run lint`, `bun run typecheck`, and `bun run prettier`. Explain lint exceptions with `// eslint-disable-next-line <rule> -- <why>`.
- Follow the [changelog skill](.agents/skills/changelog/SKILL.md) for user-facing changes. Keep existing documentation accurate within its established scope. A feature can ship without a documentation change. When naming branches or committing, follow [Git conventions](.agents/skills/git-conventions/SKILL.md).
- **The maintainer owns engineering standards.** Edit `AGENTS.md`, skills, or conventions only when explicitly requested or agreed. Update a guarantee when the agreed design changes it. Flag proposed new rules separately. Follow the [documentation policy](docs/internal/documentation.md#who-changes-what).
- Report what applied, how you verified it, and any gaps. Separate pre-existing failures from those introduced by the change.
