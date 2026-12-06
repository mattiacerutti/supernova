# Release process

Supernova releases are published by the [Release workflow](../../.github/workflows/release.yml), manually for stable or nightly builds and on a schedule for nightlies.

The workflow creates a release-prep commit, builds desktop artifacts, and publishes a GitHub Release.

## Changelog

Release notes come from `## [Unreleased]` in the root [CHANGELOG.md](../../CHANGELOG.md). The stable workflow moves that section into a new version section; never write one by hand. Which changes get an entry and how to write it are in the [changelog skill](../../.agents/skills/changelog/SKILL.md).

## Versions

A version with a suffix (`0.1.0-beta.1`) is always a prerelease, and prereleases are never marked as GitHub's latest release.

## Release workflow

Stable automation prepares the changelog, workspace versions, and lockfile in a release-prep commit, verifies and builds that revision, then pushes it and publishes the release. Existing tags/releases are refused. The workflow and [release scripts](../../scripts/release) own the exact steps; do not manually duplicate preparation or overwrite published history.

Nightly releases use unreleased notes without promoting them into a version section or pushing the release-prep commit to the branch. They are prereleases, not GitHub's latest stable release.

## Release artifacts

Check the workflow's platform matrix and [Electron Builder configuration](../../apps/desktop/electron-builder.config.mjs) for current targets and formats. Published assets include updater metadata as well as installers/packages; a downloadable app alone does not prove the update path works.

## Manual checklist

Before running a release:

1. Confirm `main` is green in CI.
2. Confirm `CHANGELOG.md` has the release notes under `## [Unreleased]`.
3. Open GitHub Actions and run the `Release` workflow.
4. Choose the intended channel and enter the version for a stable release.
5. Set `prerelease` for a preview on the stable workflow; nightlies are always prereleases.
6. Leave `signed` enabled for production and verify signing actually occurred. Missing credentials can cause an unsigned fallback; build success is not proof of signing. Unsigned macOS builds cannot receive automatic updates.
7. Wait for the workflow to complete. For stable releases, confirm the release-prep commit reached the triggering branch.
8. Download and sanity-check the published artifacts, including installation, startup, and update metadata.
