---
name: upgrade-pi
description: Upgrade Supernova's Pi libraries (@earendil-works/chord, pi-ai, pi-durable, pi-coding-agent, pi-schema) to a new version. Covers what breaks, what can be simplified, ported upstream code, and migration safety.
disable-model-invocation: true
---

# Upgrading Pi's libraries

An upgrade has two deliverables, in this order:

1. **A report** for the user, before any edit: blockers, breaking changes that touch Supernova, data and wire compatibility, workarounds the new version makes unnecessary, ported code that changed upstream, and the plan. Agree on scope before changing code.
2. **The upgrade**, once agreed: one coherent change with tests at the right layer, the checks in `AGENTS.md` "Before you report done", and docs.

The packages move in lockstep: each one pins the others to its exact version. Bump all five together (`grep -rn '"@earendil-works/' --include=package.json apps packages --exclude-dir=node_modules`), never one alone.

## Get both versions to compare

- `npm view @earendil-works/<pkg> versions --json` lists releases; `npm view @earendil-works/<pkg>@<v> dependencies` shows the lockstep pins.
- If npm or bun fails with 401 (a stale `~/.npmrc` token or a private mirror in an old lockfile), download the tarball directly: `curl -sSL https://registry.npmjs.org/@earendil-works/<pkg>/-/<pkg>-<v>.tgz`. Don't touch the user's credentials. For a throwaway checkout whose lockfile points at a private mirror, rewrite the URLs in that copy only.
- Unpack the current and target versions side by side in `/tmp`. Each package ships `CHANGELOG.md`, `dist/**/*.d.ts`, and `dist/**/*.js.map`, whose `sourcesContent` holds the original TypeScript. Chord also ships `docs/` (design notes per slice, `plugin-authoring.md`), and pi-coding-agent ships `docs/`. Use these instead of guessing.
- Read every changelog section between the two versions, not only the newest. Breaking changes land in intermediate releases.

## 1. What breaks

Go through every **Breaking Changes** entry of every package and intermediate version. For each one, grep Supernova for the API it names (`apps packages --include=*.ts --include=*.tsx --exclude-dir=node_modules`) and classify it:

- **Affects us**: name the files and what changes there.
- **Doesn't**: one line saying why (we don't use the API, or only through a path that is unchanged).

Then let the compiler find what the changelog missed. Bump in a copy or on the branch, `bun install`, `bun run typecheck`. Turbo stops at the first failing package (contracts first), so typecheck each package directly (`cd packages/<p> && npx tsc --noEmit`, web: `npx tsc -b`) to see every error at once.

Places that break most often:

- **Chord remote contracts** (`packages/contracts/src/services/*/services.ts`) and every `host.serve` of them: contract shape, factory signature, admission, what a reference exposes. The web runtime (`packages/web/src/runtime/references.ts`, `client.ts`) and the test fakes in `packages/web/tests` (`timeline/connection.ts`, `support/test-server.ts`, `unit/**`) serve the same contracts, so they break with them.
- **Chord's link protocol and contract fingerprints.** A change means an open tab or desktop app on the old build is refused on reconnect and must reload. Say so in the report.
- **Durable result and hook shapes** (`features/extensions/lib/events.ts` bridges Pi extension events onto Durable hooks; `migrations/user-data/durable.ts` replays commits).
- **Store and document APIs** (`lib/chord/store.ts`, `hosts/`, `migrations/user-data/migrate.ts`).
- **pi-coding-agent types** used by `features/extensions/` (Pi extensions are the one place Supernova still loads Pi's application layer).
- **pi-ai provider and model types** in `features/providers/`, including renamed APIs a user's `models.json` may name.

## 2. Data and wire compatibility

Users' data is in `~/.supernova`. Never point a server or test at it (see Hazards in `AGENTS.md`).

- **Storage migrations.** Look for new entries in pi-durable's `dist/storage/sqlite/migrations.js` (`{version: N, statements}`) and `dist/storage/store/migrations.js`/`tables.js` (`evolveTable`), and in Chord's `dist/store/schema.js`. Read what each one rewrites. They run when storage is opened, inside a transaction, and an older library then refuses the newer schema ("SQLite schema version N is newer than supported"): downgrade stops being possible. Say so in the report.
- **How they meet Supernova's own migration** (`packages/agent-runtime/src/migrations/user-data/`): it copies each old session file, opens the copy through Durable (which upgrades it), and reads it both through `Storage` and with raw SQL. Check which columns the raw SQL reads (`durable.ts`): a Durable migration that rewrites one of them changes what the conversion sees. The original stays in the old folder untouched, so the release that wrote it can still open it; keep it that way.
- **Prove it on real files.** `tests/integration/migrations/user-data/released-roots.test.ts` starts the server on copies of data roots that released servers wrote (`tests/support/released-roots/`). Run it after the bump. Then break each new library migration in `node_modules` (make it a no-op), check that the test fails, and restore the file. If the upgrade is the first release whose layout differs from every fixture, add a fixture written by the **previous** release, following `released-roots/README.md`. Never regenerate an existing one.
- **Persisted names.** `tests/integration/hosts/persisted-names.test.ts` asserts what is on disk. If a library changes how a name is stored (not the name itself), update the expectation and say in its comment why it is no rename. A real rename needs a migration.

## 3. What we can now drop

Look for code that exists only because of a library limitation, and check each against the new version:

- `grep -rn 'TODO(' apps packages --include=*.ts --include=*.tsx --exclude-dir=node_modules`. Tags name the dependency: `TODO(pi-durable)`, `TODO(pi-tasks)`, and so on. Each says what would resolve it; check whether the new version provides that.
- Comments that explain a library quirk: `grep -rniE 'workaround|upstream|Chord (keeps|does not|refuses|cannot)|Durable (keeps|does not|cannot)|pi-ai|without it' ...`. Also casts to library types (`as ChordStore`, `as unknown as`), proxies or wrappers around library objects, and defensive copies.
- Match them against the changelogs' **Fixed** and **Added** entries, and check the types too. A TODO can be stale: the feature may already exist in the current version (the stream options TODO was resolvable on the version it was written for).
- For each candidate, verify in the new version's code that it really covers our case before removing anything, and test the behavior the workaround protected.
- Also note **new features that would serve an existing workflow** (a faster image processor, a new hook). Report them as options with trade-offs; don't adopt them unasked.

## 4. Code ported from Pi

Supernova owns some code copied from Pi's application layer (`docs/internal/agent-runtime.md`, "Pi's libraries"). Each such file names its source and the version or commit it came from in its first comment:

```sh
grep -rnE 'Ported from|[Bb]orrowed from|from Pi \(' apps packages --include=*.ts --exclude-dir=node_modules
```

These are mostly in `features/providers/` (the pi.dev catalog, `models.json`'s schema, value syntax, and merge), plus `features/settings/lib/schema.ts`, `features/chat/lib/prompt/system-prompt.ts`, and `lib/http.ts`. For each one:

1. Diff the upstream file between the version it names and the target version. Both are in the published pi-coding-agent package: `dist/core/<file>.js.map` holds the TypeScript in `sourcesContent`.
2. Classify each upstream change:
   - **Port it**: a bug fix, a security fix, a provider or protocol change our copy needs, or a new field users would expect in a file whose format we share with Pi (`models.json`, `settings.json`).
   - **Skip it**: anything tied to Pi's CLI or TUI, something our copy deliberately removed (the file's first comment lists what differs, e.g. "Unlike upstream..."), or a feature Supernova has no use for.
   - **Ask**: changes to user-visible behavior or file formats where either choice is defensible.
3. Port what qualifies, keeping our deliberate differences. Then update the version in the file's first comment, also for a file whose upstream didn't change (it is now checked against the new version). A comment naming an old version means "not checked since".
4. If a library now exports what we ported, prefer the library and delete our copy (`AGENTS.md`: reuse Pi's libraries where they own the problem).

## 5. Make the change

- Follow the library's own migration notes in its changelog. They are written for this. If the library offers a new idiom for a pattern we use (Chord's ticks replacing variants), use it the way its docs show, not a shim that imitates the old shape.
- Keep access checks at the trust boundary as strict as before: a factory that threw `forbidden` for a principal must still refuse it, at the same point or earlier.
- Update tests that asserted the old shape so they assert the same guarantee in the new shape. Don't delete what they guard.
- A removed workaround gets a test of the behavior it protected, at the outermost layer that observes it (see the [testing skill](../testing/SKILL.md)). Check that the test fails without the change.
- Fix comments that name the old version or describe old library behavior. `docs/internal/` guides that describe a library concept (`contracts.md`, `session-runtime.md`) are updated in the same change.

## 6. Verify

Run all of it, not only the touched files: an upgrade is a shared boundary.

```sh
bun run lint && bun run typecheck && bun run prettier
bun run test       # every package; agent-runtime's integration suite covers migrations and the wire
bun run test:e2e   # the contracts and protocol changed under the real built server
```

The E2E harness gives each worker its own `HOME` and `SUPERNOVA_HOME`, so it is safe to run. Run `test:timeline` only if streaming or rendering behavior changed.

## 7. Report

- **Changelog** ([changelog skill](../changelog/SKILL.md)): one entry for the upgrade itself, plus an entry for each user-visible effect a user of the last stable release would notice (a renamed `models.json` API, a setting that now applies, data that can no longer be opened by older versions). Library internals are not entries.
- **The final summary** says: what broke and how it was fixed; what was dropped; what ported code was updated, skipped, or left for a decision; what migrations run on users' data and how that was proven; what open clients will see (a reload after a protocol change); and anything the user must decide.
