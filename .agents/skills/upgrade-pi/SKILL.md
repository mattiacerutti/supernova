---
name: upgrade-pi
description: Assess and upgrade Supernova’s Pi dependencies, including upstream changes, data migrations and client compatibility.
disable-model-invocation: true
---

# Upgrading Pi's libraries

An upgrade has two deliverables, in this order:

1. **A report** for the user, before any edit: blockers, breaking changes that touch Supernova, data and wire compatibility, workarounds the new version makes unnecessary, ported code that changed upstream, and the plan. Agree on scope before changing code.
2. **The upgrade**, once agreed: one coherent change with tests at the right layer, the checks in `AGENTS.md` "Before you report done", and any necessary documentation corrections.

## Discover the upgrade

Find direct Pi and Chord dependencies in the workspace manifests (`rg '"@earendil-works/' -g package.json`). Check dependency fields, workspace pins and the lockfile. A package mentioned only in a build command is not a version declaration. Record each consumer, resolved version and target. Follow exact pins between packages and move the coupled set together. Flag missing releases and incompatible pins before editing.

## Get both versions to compare

- `npm view @earendil-works/<pkg> versions --json` lists releases; `npm view @earendil-works/<pkg>@<v> dependencies` shows the lockstep pins.
- If npm or bun fails with 401 (a stale `~/.npmrc` token or a private mirror in an old lockfile), download the tarball directly: `curl -sSL https://registry.npmjs.org/@earendil-works/<pkg>/-/<pkg>-<v>.tgz`. Don't touch the user's credentials. For a throwaway checkout whose lockfile points at a private mirror, rewrite the URLs in that copy only.
- Unpack the current and target versions side by side in `/tmp`. Look for `CHANGELOG.md`, `dist/**/*.d.ts`, and `dist/**/*.js.map`, whose `sourcesContent` holds the original TypeScript. Check bundled `docs/` for the protocol and extension contracts. Use these instead of guessing.
- Read every changelog section between the two versions, not only the newest. Breaking changes land in intermediate releases.

## 1. What breaks

Go through every **Breaking Changes** entry of every package and intermediate version. For each one, grep Supernova for the API it names (`apps packages --include=*.ts --include=*.tsx --exclude-dir=node_modules`) and classify it:

- **Affects us**: name the files and what changes there.
- **Doesn't**: one line saying why (we don't use the API, or only through a path that is unchanged).

Check the compiler in a disposable copy with the proposed versions before editing the user's checkout. Run `bun install` and `bun run typecheck`. If one failure stops dependent checks, run the affected workspaces’ typecheck scripts individually. Report any gaps.

Trace changed types through both ends of each boundary. For Chord, include the contract, serving facets, remote consumers and test hosts. Check Durable hooks and replay, extension adapters, provider identifiers and formats a user can name in configuration. A clean compile can miss changes to serialized data or defaults.

## 2. Data and wire compatibility

Users' data is in `~/.supernova`. Never point a server or test at it (see Hazards in `AGENTS.md`).

- **Storage migrations.** Compare upstream schema versions, migration statements and table evolution. What runs automatically on open? Which values change? Check what an older binary does with the upgraded store. Verify on a disposable fixture created with the prior versions.
- **Supernova migrations.** Follow [persistence changes](../../../docs/internal/session-runtime.md#persistence-changes) from reading the old layout through writing and reopening the new one. Check replay of older task and document versions. Run the migration tests and verify the backup stays untouched.
- **Persisted names.** Inspect the persisted names test. Distinguish a changed physical encoding from a renamed owner. Explain any encoding change before updating expectations. A real rename needs a migration.
- **Open clients.** Check protocol negotiation and contract fingerprints against the [wire compatibility rules](../../../docs/internal/contracts.md#compatibility). Determine whether an older tab or desktop build can reconnect, needs a reload or will fail on a later call. Report what you verified.

## 3. What we can now drop

Look for code that exists only because of a library limitation, and check each against the new version:

- `grep -rn 'TODO(' apps packages --include=*.ts --include=*.tsx --exclude-dir=node_modules`. Tags name the dependency: `TODO(pi-durable)`, `TODO(pi-tasks)`, and so on. Each says what would resolve it; check whether the new version provides that.
- Comments that explain a library quirk: `grep -rniE 'workaround|upstream|Chord (keeps|does not|refuses|cannot)|Durable (keeps|does not|cannot)|pi-ai|without it' ...`. Also casts to library types (`as ChordStore`, `as unknown as`), proxies or wrappers around library objects, and defensive copies.
- Match them against the changelogs' **Fixed** and **Added** entries, and check the types too. A TODO can be stale: the feature may already exist in the current version.
- For each candidate, verify in the new version's code that it really covers our case before removing anything, and test the behavior the workaround protected.
- Also note **new features that would serve an existing workflow** (a faster image processor, a new hook). Report them as options with trade-offs; don't adopt them unasked.

## 4. Code ported from Pi

Supernova owns some code copied from Pi's application layer (see [Pi’s libraries](../../../docs/internal/engine.md#pis-libraries)). Each such file names its source and the version or commit it came from in its first comment:

```sh
grep -rnE 'Ported from|[Bb]orrowed from|from Pi \(' apps packages --include=*.ts --exclude-dir=node_modules
```

For each source identified by a provenance comment, compare it with the target:

1. Diff the upstream file from the recorded version or commit, which may predate the installed version. Check published source maps for `sourcesContent`. If either endpoint is unavailable, flag the gap and leave its provenance intact.
2. Classify each upstream change:
   - **Port it**: a bug fix, a security fix, a provider or protocol change our copy needs, or a new field users would expect in a file whose format we share with Pi (`models.json`, `settings.json`).
   - **Skip it**: anything tied to Pi's CLI or TUI, something our copy deliberately removed (the file's first comment lists what differs, e.g. "Unlike upstream..."), or a feature Supernova has no use for.
   - **Ask**: changes to user-visible behavior or file formats where either choice is defensible.
3. After scope is agreed, port what qualifies, keeping our deliberate differences. Then update the version in the file's first comment, also for a file whose upstream didn't change (it is now checked against the new version). A comment naming an old version means "not checked since".
4. If a library now exports what we ported, verify it preserves our behavior before replacing our copy (`AGENTS.md`: reuse Pi's libraries where they own the problem).

## 5. Make the change

- Follow the library's own migration notes in its changelog. They are written for this. If the library offers a new idiom for a pattern we use (Chord's ticks replacing variants), use it the way its docs show, not a shim that imitates the old shape.
- Keep access checks at the trust boundary as strict as before: a factory that threw `forbidden` for a principal must still refuse it, at the same point or earlier.
- Update tests that asserted the old shape so they assert the same guarantee in the new shape. Don't delete what they guard.
- A removed workaround gets a test of the behavior it protected, at the outermost layer that observes it (see the [testing skill](../testing/SKILL.md)). Where possible, reproduce the failure on the old library without the workaround, then run the same test on the target without it.
- Recheck dependency resolution against the proposed set. Fix stale comments and correct existing documentation where an upgrade changes its guarantees or user instructions. Follow the [changelog skill](../changelog/SKILL.md) for release notes.

## 6. Verify

Run all of it, not only the touched files: an upgrade is a shared boundary.

```sh
bun run lint && bun run typecheck && bun run prettier
bun run test       # every package; engine's integration suite covers migrations and the wire
bun run test:e2e   # the contracts and protocol changed under the real built server
```

The E2E harness gives each worker its own `HOME` and `SUPERNOVA_HOME`, so it is safe to run. Run `test:timeline` only if streaming or rendering behavior changed.

## 7. Report

- **The final summary** says: what broke and how it was fixed; what was dropped; what ported code was updated, skipped, or left for a decision; what migrations run on users' data and how that was proven; what open clients will see (a reload after a protocol change); and anything the user must decide.
