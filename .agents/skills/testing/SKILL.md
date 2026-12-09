---
name: testing
description: How to write and run Supernova tests. Use when adding or changing a test, fixing a bug, or deciding which suite covers a change, in any package.
---

# Testing

Put a test in the **outermost layer that can observe the behavior**. The model is the only fake. Lint rejects `vi.fn`/`vi.mock` and `{} as` casts in agent-runtime tests; this covers the judgment. Don't commit recorded output such as snapshots or golden files: assert the behavior directly.

## Layers

| Layer           | Where                                      | For                                                                                                           |
| --------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Behavior E2E    | `packages/web/tests/e2e`                   | Anything a user does or sees: what is sent, what the model receives, what is on disk, what survives reload    |
| Integration     | `packages/agent-runtime/tests/integration` | Races, injected failures, recovery, migrations, the wire contract: what the UI cannot drive deterministically |
| Unit            | `tests/unit`                               | Pure functions only: paging, limits, model defaults                                                           |
| Timeline visual | `packages/web/tests/timeline`              | Scrolling, pinning, motion measured per frame. Not in CI; run only after timeline rendering changes           |

A user-facing feature needs an E2E test for its main flow and for each failure the user can see. A race the E2E suite shows only under load gets a deterministic integration test that holds the step open (a `vi.spyOn` on the real object that awaits a gate), never a sleep. Do not unit-test hooks, small components, or rendering; cover them through E2E. A test of an outcome rather than a frame belongs in E2E, not the timeline suite.

**Failure mode:** asserting what the implementation calls instead of what happens. `expect(chat.sendMessage).toHaveBeenCalled()` passes while the message never reaches the model; `model.requests` and the timeline text do not.

## Real objects

- Integration: start the server host with `tests/support/test-runtime.ts` (`createPiTestRuntime`, with `providers` from pi-ai's `fauxProvider`) over a temporary data root, and observe it with `observe()`. Its `store` and `operations` reach the server's own objects, as the services do. Use `tests/support/server-host.ts` when payload parsing, error codes, or replication are part of the behavior; a remote state member holds a value only while subscribed, so subscribe before reading.
- Seed history by running turns against the faux model, not by writing entries.
- A migration test starts the server on an old layout, as a user's first start does. For what a released server wrote, start from a copy of its files in `tests/support/released-roots/` (`copyReleasedRoot`): data written by the current libraries cannot show that a library upgrade still reads what users have on disk. A release that changes the layout adds its own folder there, written by that release; never regenerate one. `tests/support/old-layout.ts` writes the old layout's shapes for cases a fixture does not cover (a broken file, a crash halfway).
- If a class's test has to construct another feature to run, the feature boundary is wrong: narrow the dependency with `Pick` instead.
- Web: build chat documents with `tests/support/session.ts`, never cast literals. Reach a server through `tests/support/test-server.ts`: a real Chord host over memory links, with `Published` values the test changes.

## Behavior E2E

`tests/e2e/harness` owns the system under test; specs never start processes or write app state.

- Each Playwright worker runs its own production server, scripted model, and `HOME`. Every test gets a fresh project opened through the UI; set its contents with `test.use({projectFiles, projectGit, projectSkills})`.
- Script each model turn before the message that causes it: `reply`, `useTools`, `fail`, or `hold`. `model.requests` is what the model received. An unscripted request, or a scripted turn never used, fails the test.
- Locate elements by role, label, or text. A control without an accessible name is an accessibility bug in the component.
- Retries are off: run a new test with `--repeat-each=5` before relying on it.
- `SUPERNOVA_E2E_SKIP_BUILD=1` reuses the last build; use it only when you changed tests, not source.

## Running

```sh
bun run test           # unit and integration, every package
bun run test:e2e       # after client, server, contract, or user-flow changes
bun run test:timeline  # only after timeline rendering, animation, or interaction changes
```

Run the files you touched first, then the suites above. CI runs `test` (Linux and Windows) and `test:e2e` on every pull request.
