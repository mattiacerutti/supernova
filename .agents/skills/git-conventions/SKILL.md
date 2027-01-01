---
name: git-conventions
description: Name branches, write Conventional Commit messages and PR titles, and commit selected changes when requested.
---

# Git conventions

Choose the diff that matches the request. For a commit, inspect the staged changes. For a PR, read the full branch diff from the merge base with its target. For a proposed branch, use the intended work, including any relevant local edits. Naming something grants no permission to create or publish it.

Identify the outcome that explains why the changes belong together. Use the request to recover intent and the diff to check what actually shipped. If unrelated work is mixed in, keep it out of the summary and the commit.

## Branch names

Use `<type>/<short-kebab-case-summary>`, for example `feature/added-session-search`, `fix/fixed-reconnect` or `refactor/session-runtime`. Follow the existing branch vocabulary. A feature branch can use `feature/` while its commit uses `feat`.

## Commit messages and PR titles

Use `type(scope?): description` with an imperative summary, at most 72 characters. Inspect recent subjects (`git log --oneline -20`) for specificity and style. Name the overall outcome, even when the work spans several packages.

### Scopes

Identify the current package from the changed paths and its manifest. Check recent history for that package with `git log -30 --format=%s -- <path>`. Use an established scope that still names the package. Old names can dominate history after a rename. If the current package has no established scope, omit it.

Omit the scope when:

- The change spans several scopes, such as a feature touching the web client, the runtime, and the contracts: `feat: add session search`, not `feat(web,server): …` or a scope picked from one part of it.
- The type already says where it is (`ci`, `docs`, `chore`, `build`): `docs: shrink the internal guides`, `ci: cache Playwright browsers`. The release workflow's own `chore(release): vX.Y.Z` commits are the exception; don't write those by hand.
- No existing scope fits.

### Examples

A settings change that touches only the web client:

Bad (one line per subchange, invented scopes):
feat(ui): update settings form
refactor(api): rename settings endpoint
test(settings): add settings persistence coverage

Good:
feat(web): persist user settings
feat(web): save preferences across restarts

The same feature built across the web client, the runtime, and the contracts:

Bad: feat(web): persist user settings
Good: feat: persist user settings

## When suggesting

When the user asks for commit message suggestions, output up to 5 alternatives that all describe the same overall change, differing only in wording or scope.

- One per line
- No numbering
- No quotes
- No explanations

## When committing

When you are the one committing, pick the single best message yourself and commit with it; don't ask the user to choose.

- Commit only when the user asked you to, or the task clearly includes it.
- Inspect `git diff --cached` before committing. If staged work belongs to another task, preserve it and isolate your commit.
- Stage only the files you changed for this task, by explicit path. Never use `git add -A` or `git add .`, and never stage files you didn't touch (other work, local scratch files such as `plan*.md`).
- If the staged changes are unrelated to each other, split them into separate commits, one message each.
- Don't bypass hooks (`--no-verify`) and don't amend or rewrite commits you didn't make unless asked.
- Report the commit hash and message when done.
