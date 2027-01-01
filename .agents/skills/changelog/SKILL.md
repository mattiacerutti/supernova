---
name: changelog
description: Decide whether a user-facing change or bug fix needs a changelog entry and write release notes for users upgrading Supernova.
---

# Changelog

`## [Unreleased]` in the root `CHANGELOG.md` becomes the next stable release's notes: the release workflow moves it into a version section and publishes it as the GitHub release. Write every entry for a user upgrading from the **last stable release**.

## Does it need an entry?

Only user-facing, release-relevant changes get one. Internal cleanup, refactors, tests, and documentation-only changes need none unless they affect released behavior or release operations.

For a Pi upgrade, record the new runtime version once and describe distinct compatibility or behavior changes users will encounter. Leave library internals out.

**A change to something that isn't released yet is not a new entry.** Before adding `Fixed`, `Changed`, or `Removed`, check whether the behavior you're changing is in the last stable release:

1. The feature itself was introduced on this branch (`git diff main...HEAD -- CHANGELOG.md`), or its introduction sits under `## [Unreleased]` → it is unreleased. Don't add an entry. Edit the existing entry if what it describes changed; delete it if the feature was removed.
2. The behavior is described in a released version section, or exists at the latest stable tag (`git tag --list 'v*' --sort=-v:refname | grep -v -- -` gives the tags without a prerelease suffix) → it is released. Add the entry.

**Failure mode:** on a feature branch, the agent adds `Added worktree sessions`, then the review finds two bugs, and the agent appends `Fixed worktree sessions failing on detached HEAD` and `Fixed the worktree picker losing focus`. No user ever had the broken version, so those lines describe bugs nobody will hit. The right result is the single `Added` entry, reworded only if the fixes changed what it says.

## Writing it

- Add under `## [Unreleased]` only. Read the whole section first and append to its existing subsection: `### Breaking Changes`, `### Added`, `### Changed`, `### Fixed`, or `### Removed`. Never add or duplicate headers, never create a version section, and never edit a released section.
- One concise, product-facing sentence describing observable behavior, not the implementation or the wording of the request. Add a second sentence only to explain an important user or release impact.
- Plain past tense matching the subsection: `Added …`, `Changed …`, `Fixed …`, `Removed …`.
- Mention technical details only when they are part of the user-facing surface: a command, setting, file type, provider, or platform.
- Write `Changed the sidebar to keep project actions visible while resizing the window`, not `Implemented requested sidebar refactor`.

Attribution:

- Internal issue fixes: `Fixed foo bar ([#123](https://github.com/mattiacerutti/supernova/issues/123))`
- External contributions: `Added feature X ([#456](https://github.com/mattiacerutti/supernova/pull/456) by [@username](https://github.com/username))`
