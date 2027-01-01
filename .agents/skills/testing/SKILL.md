---
name: testing
description: Design, write and run Supernova tests when implementing behavior, reproducing a bug or deciding how to verify a change.
---

# Testing

## Choose what would prove the behavior

Name a plausible broken implementation. What would a user, another client or a subsequent server process observe if it shipped? Pick the outermost layer that can distinguish that failure from success. Fake only the model.

For example, seeing a submitted message in the timeline can prove that the UI displayed it. The same assertion can pass if the server never receives it. Inspect the model request to prove delivery. To prove persistence, read the committed data independently.

For a regression, run the test against the broken behavior when possible. Check that it fails for the expected reason. If it passes, revisit the setup and observation before changing the assertion. Keep unrelated work intact when comparing revisions.

## Layers

| Layer           | Where                               | For                                                                                                           |
| --------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Behavior E2E    | `packages/web/tests/e2e`            | Anything a user does or sees: what is sent, what the model receives, what is on disk, what survives reload    |
| Integration     | `packages/engine/tests/integration` | Races, injected failures, recovery, migrations, the wire contract: what the UI cannot drive deterministically |
| Unit            | `tests/unit`                        | Pure functions only: paging, limits, model defaults                                                           |
| Timeline visual | `packages/web/tests/timeline`       | Scrolling, pinning, motion measured per frame. Not in CI; run only after timeline rendering changes           |

A user-facing feature needs an E2E test for its main flow and for each failure the user can see. A race the E2E suite shows only under load gets a deterministic integration test that holds the step open (a `vi.spyOn` on the real object that awaits a gate), never a sleep. Do not unit-test hooks, small components, or rendering; cover them through E2E. A test of an outcome rather than a frame belongs in E2E, not the timeline suite.

For a race, identify the interval in which the wrong outcome is possible. Hold the first operation there, observe that it reached the gate, then perform the competing action. Release the gate even on failure. Wait until the late operation has had a chance to change the result before checking the final state.

Assert the behavior directly. Keep recorded output such as snapshots and golden files out of Git.

## Real objects

- Integration: start the server host with `tests/support/test-runtime.ts` (`createPiTestRuntime`, with `providers` from pi-ai's `fauxProvider`) over a temporary data root, and observe it with `observe()`. Its `store` and `operations` reach the server's own objects, as the services do. Use `tests/support/server-host.ts` when payload parsing, error codes, or replication are part of the behavior; a remote state member holds a value only while subscribed, so subscribe before reading.
- Seed history by running turns against the faux model, not by writing entries.
- A migration test writes the old layout with `tests/support/old-layout.ts` (the old catalog) and `tests/support/old-session-file.ts` (an old session file) and starts the server on it, as a user's first start does. Never write an "old" file with the current libraries: it is already in their current format.
- Web: build typed chat views and session fixtures with `tests/support/session.ts`, never cast literals. Reach a server through `tests/support/test-server.ts`: a real Chord host over memory links, with `Published` values the test changes.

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
