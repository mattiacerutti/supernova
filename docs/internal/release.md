# Release process

Use the [Release workflow](../../.github/workflows/release.yml) in GitHub Actions. It builds and verifies a prepared revision before publishing. The workflow and [release scripts](../../scripts/release/) own version updates, the lockfile, release notes, and tagging. They refuse existing tags and releases. Never overwrite published history.

## Choose a channel

| Channel                    | Release notes                                                                               | What reaches the branch                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Stable, including previews | Automation moves `## [Unreleased]` into a version section. Never write the section by hand. | The release-prep commit goes to the triggering branch.                                 |
| Nightly                    | Uses unreleased notes without promoting them.                                               | The prepared revision stays off the branch. Scheduled runs skip an unchanged revision. |

Nightlies and versions with a prerelease suffix are always prereleases. Use `prerelease` for a preview on the stable channel even when the version has no suffix. A prerelease must never become GitHub's latest release.

## Manual checklist

1. Confirm CI is green on `main`. Check the [unreleased notes](../../CHANGELOG.md) against the [changelog skill](../../.agents/skills/changelog/SKILL.md).
2. Run `Release` with the intended channel. Supply the version for stable and check the prerelease setting. Leave `signed` enabled for production.
3. Check signing in the build logs for each platform. Missing credentials can result in a successful unsigned build. Unsigned macOS builds require manual reinstallation for future updates. Windows updates still work, but SmartScreen may warn on download.
4. After publication check the tag, prerelease and latest status, and the stable release-prep commit on the triggering branch.
5. Check published assets against the workflow matrix and [Electron Builder configuration](../../apps/desktop/electron-builder.config.mjs). Download and test installation and startup. Verify updater metadata alongside the installers so existing users can find the release.
