# Supernova

Supernova is an opinionated development environment built on Pi's libraries. The server owns execution, credentials, sessions, and workspace access; the browser and Electron clients control it over Chord. Paths always refer to the server's machine. Desktop is a shell, not a second runtime.

## What we care about

- **Speed is a feature.** Long sessions, rapid streams, and dense timelines must stay responsive. Weigh rendering, network, and runtime cost, not only the empty screen.
- **Correctness before convenience.** Behavior stays predictable through reconnects, restarts, and partial streams. A simpler implementation that loses work or hides a failure is not simpler.
- **Polish is part of the work.** Loading and failure states, keyboard interaction, scrolling, spacing, and transitions belong to the feature, not a later pass.
- **Minimal by choice.** A feature must improve a real agentic coding workflow enough to justify its complexity, interface weight, and maintenance. Supernova is for developers who review, test, and own what agents produce; it is not a no-code generator, an autonomous system that removes engineering judgment, or a configurable replacement for every tool. Minimal means fewer concepts and less chrome, never fewer safeguards: checkpoints, failure states, and recovery stay first-class.
- **Pi is the engine, not the product.** Supernova is not a front end for Pi's coding agent. Reuse Pi's libraries wherever they own the problem and keep provider-specific work out of Supernova's code; Supernova owns what an application decides (its data, settings, instructions and skills, system prompt).
- **Small systems.** Stop at the first option that meets the requirement: no change, existing code, the platform, an installed dependency, then new code. No speculative options, wrappers, or single-use abstractions. Never simplify away validation at a trust boundary, data-loss protection, security, or accessibility.

## Structure is how the code is read

The author navigates and reviews this codebase by its tree. A file's whole path, its parent folders and its name together, must say what the file does before anyone opens it. A badly placed or vaguely named file is a defect even when the code inside works; treat it with the same weight as a failing test.

- **The path reads as a sentence.** `features/chat/lib/prompt/skills.ts` reads as "the chat feature's logic, for the prompt, about skills": an agent skill injected into a chat's prompt. Every segment adds meaning, and none repeats another.
- **Names are short and intentional.** `instructions.ts`, `skills.ts`, `document.ts`. The folders carry the context, so the name doesn't restate it (`transcript/document.ts`, not `transcript/chat-transcript-document.ts`). No vague names (`utils`, `helpers`, `common`, `misc`, `data`).
- **Subfolders, not file dumps.** Group files by subfeature, each subfeature in its own folder. A folder holding several files that are unrelated to each other is wrong, whatever their count. This is the model to copy:

  ```text
  features/chat/
    lib/
      checkpoints/    git-commands.ts  git-paths.ts  ref-names.ts  shadow-repository.ts
      prompt/         instructions.ts  resources.ts  skills.ts  system-prompt.ts
      storage/        reads.ts  state.ts
      transcript/     context-usage.ts  document.ts  history-pages.ts
      user-message/   images.ts  text.ts
    natives/
    tools/web-fetch/
  ```

- **One recognizable shape.** Things of the same kind are laid out the same way. Every agent-runtime feature has `contract.ts`, `facet.ts`, `natives/`, `lib/`, `operations/`, `tools/`; every web feature has the same fixed folders. Once you know one feature, you know where everything is in all of them. Reuse the same subfolder names across `api/`, `components/`, `lib/`, and `stores/` for the same concern. Before creating a file, look at its siblings and match their pattern.

Decide where a file lives and what it's called before writing it. If a new file would land next to files it has nothing to do with, create the subfolder for its concern. If the folder you're adding to is already a dump, put your file in the right subfolder and point the dump out in your report; don't reorganize code outside the task without asking.

## Hazards

- `~/.supernova` is the user's real data. Development uses `~/.supernova-dev` (or `SUPERNOVA_HOME`); never point a server or test at the real root. One server runs per data root.
- Don't restart or kill processes you didn't start, and don't use live sessions, credentials, or workspace state as test fixtures.
- The WebSocket has no authentication. Never add a path that exposes the server beyond its owner.
- Persisted Chord names (`supernova.data.*`, their tables and documents) are on users' disks. Renaming one needs a migration; `persisted-names.test.ts` fails if you forget.

## Where code lives

| Path                     | Owns                                                                            |
| ------------------------ | ------------------------------------------------------------------------------- |
| `apps/server`            | Headless Node API, CLI, HTTP/WebSocket routing. Never hosts the UI.             |
| `apps/desktop`           | Electron shell, bundled renderer, local API child, OS integration.              |
| `packages/web`           | React/Vite client. No native or filesystem assumptions.                         |
| `packages/agent-runtime` | Node-only runtime: feature modules over Pi's libraries, composed by the server. |
| `packages/contracts`     | Environment-neutral schemas and Chord service contracts.                        |

Bun manages packages and scripts; the server runs on Node. Run commands from the repository root. ESLint enforces imports, file naming, layer and feature boundaries, and most React and contract conventions; its messages name the fix. A rule exception is `// eslint-disable-next-line <rule> -- <why>`.

## Tests

Every behavior change ships with a test in the **outermost layer that can observe it**. The model is the only fake.

- A user-facing change needs a behavior E2E test (`packages/web/tests/e2e`) for its main flow and for each failure the user can see.
- Races, injected failures, recovery, and migrations get an integration test over the real server host (`packages/agent-runtime/tests/integration`), holding the racing step open rather than sleeping.
- Unit tests are for pure functions only.

Failure mode to avoid: a fix to "archive loses the session's checkpoints" lands with a unit test of a helper, or a test that replaces `Sessions` with `vi.fn()`. Neither would fail if archive broke again. Drive archive through the real server host and assert the checkpoints on disk.

Read the [testing skill](.agents/skills/testing/SKILL.md) before writing tests: it covers the harnesses, fixtures, and model scripting.

## Comments

A comment says only what the code cannot: why, which invariant, which external quirk, where ported code came from. Most declarations need none.

```ts
/** Lists the sessions. */ // Restates the name: delete it.
export function listSessions() {}

// Archived rows stay live: each write re-reads them, so revisit past ~10k sessions.
export const CATALOG_WINDOW = 100_000;
```

Use `/** */` above declarations and `//` inside bodies, one or two lines. A `TODO` says what would resolve it (`TODO: drop once the x64 build runs on an x64 runner`), not just that something is unfinished. When code and a comment disagree, fix or delete the comment in the same change, unless the comment states a safety guarantee the code breaks; then fix the code or ask.

## Before you report done

Say which of these applied and what you did:

1. **Tests** at the right layer for every changed behavior, run and passing (see Tests).
2. **Structure**: every file you added or moved has a path that explains it, sits in a folder with related files only, and matches its siblings' shape.
3. **Comments** on what you changed explain why or are absent; stale ones are fixed.
4. **Checks**: `bun run lint`, `bun run typecheck`, `bun run prettier`, and the affected test suites. Start with the tests you touched, broaden for shared boundaries, and report failures you didn't cause separately.
5. **Changelog**: follow the [changelog skill](.agents/skills/changelog/SKILL.md). A user-facing change gets an entry; a fix to something not yet released does not.
6. **Docs**: a changed guarantee or convention is updated in its one home below; shipped behavior in `docs/`.

When you commit, follow the [commit-message skill](.agents/skills/commit-message/SKILL.md).

## Read what the task needs

`docs/` is for people using Supernova; `docs/internal/` is for building it. Read the guide for the area you touch before editing it.

| When working on…                                       | Read                                                    |
| ------------------------------------------------------ | ------------------------------------------------------- |
| Package boundaries, hosting modes, the data root       | [Architecture](docs/internal/architecture.md)           |
| React UI, styling, client state, server access         | [Web](docs/internal/web.md)                             |
| Runtime features, Chord objects, Pi integration        | [Agent runtime](docs/internal/agent-runtime.md)         |
| Contracts, payloads, wire errors                       | [Contracts](docs/internal/contracts.md)                 |
| Sessions, streaming, reconnects, persistence, recovery | [Session runtime](docs/internal/session-runtime.md)     |
| Checkpoint capture, restore, Git preservation          | [Checkpoint system](docs/internal/checkpoint-system.md) |
| Publishing releases                                    | [Release](docs/internal/release.md)                     |
| Desktop icons                                          | [Icons](docs/internal/icons.md)                         |
| Writing or moving documentation                        | [Documentation](docs/internal/documentation.md)         |

When comparing with other projects, look in `.context/` first (for example `.context/pi`). If a rule here conflicts with the task, say so and get confirmation before breaking it.
