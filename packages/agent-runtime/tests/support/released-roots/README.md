# Released data roots

Files written by released Supernova servers, for the migration tests in `tests/integration/migrations/user-data/released-roots.test.ts`. Tests open copies (`copyReleasedRoot`), never these files.

| Folder    | Written by                                  | Holds                                                                                 |
| --------- | ------------------------------------------- | ------------------------------------------------------------------------------------- |
| `v0.7.0/` | `v0.7.0` (pi-durable 1.2.0)                 | `userdata/agent/sessions/`: the catalog and a session file, SQLite schema 1, state v1 |
| `v0.8.0/` | `v0.8.0` (pi-durable 1.5.1)                 | `userdata/agent/sessions/`: the catalog and a session file, SQLite schema 2, state v2 |
| `nightly` | `v0.8.1-nightly.20261208.135` (Chord 1.5.1) | The whole root after the move to stores: the server's store and a session's store     |

Each holds one session: its project at a path that does not exist, two turns with non-ASCII text, the second undone, and a title.

## Writing one

Each was written by that tag's own test runtime, against the faux model, in a checkout of the tag (`git archive <tag> | tar -x -C <dir>`, then `bun install`):

```ts
const pi = await createPiTestRuntime({sessionStorageRoot}); // the nightly: {root}
const session = await pi.sessions.create({id: "v080-session", projectPath: "/release/project"});
pi.faux.setResponses([fauxAssistantMessage("First answer ✓"), fauxAssistantMessage("Second answer")]);
await pi.sendMessage({message: "Hello é ✓ 😀", modelReference: selectedModelReference, sessionId: session.id, captureCheckpoints: false});
await pi.sendMessage({message: "Second turn", modelReference: selectedModelReference, sessionId: session.id, captureCheckpoints: false});
await pi.chat.undoCheckpoint({sessionId: session.id, force: true}); // 0.7.0: pi.sessionRuntime.undoCheckpoint
await pi.sessions.rename({sessionId: session.id, title: "Release session"});
await pi.unregister();
```

Then the folder is copied here with every journal checkpointed into its file (`PRAGMA wal_checkpoint(TRUNCATE)`) and the `-wal`, `-shm` and lock files left out. A fixture is never regenerated: a release that shipped stays as it shipped. A new release whose layout changes gets a folder of its own.
