---
name: commit-message
description: Writes Conventional Commit messages from git changes. Use whenever you commit, and when the user asks for commit messages, branch names, or similar naming suggestions for current changes.
---

# Commit Message

Write commit messages in the Conventional Commits format for the current git changes.

Use the current chat as secondary context if it helps explain the intent of the changes. Ignore unrelated earlier discussion. If the chat covers several tasks or commits, consider only the part the changes clearly support. If chat and changes conflict, trust the changes or ask.

## Rules

- Summarize the overall intent of the full changeset, at the highest useful level.
- Don't describe one file, package, or minor subchange unless the changes are truly unrelated and should be separate commits. In that case, say so (when suggesting) or make separate commits (when committing).
- Follow the repository's existing style. Inspect recent commit messages (`git log --oneline -20`) and mirror their tense and specificity.
- Conventional Commits format: `type(scope?): description`, at most 72 characters.

### Scopes

Use only a scope that already appears in the history; never invent one. List them with:

```sh
git log --format=%s -300 | grep -oE '^[a-z]+\([^)]+\)' | sort | uniq -c | sort -rn
```

The established scopes are the packages `web`, `agent-runtime`, `desktop`, and `server`, and `release` for the release workflow. Older history also has `sessions` and `providers`; prefer the package scope. Pick the one the change belongs to; a change only to `packages/contracts` has no scope of its own yet, so omit it.

Omit the scope when:

- The change spans several scopes, such as a feature touching the web client, the runtime, and the contracts: `feat: add session search`, not `feat(web,agent-runtime): …` or a scope picked from one part of it.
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

When the user asks for messages, output up to 5 alternatives that all describe the same overall change, differing only in wording or scope.

- One per line
- No numbering
- No quotes
- No explanations

## When committing

When you are the one committing, pick the single best message yourself and commit with it; don't ask the user to choose.

- Commit only when the user asked you to, or the task clearly includes it.
- Base the message on what is actually staged (`git diff --cached`), not on the whole conversation.
- Stage only the files you changed for this task, by explicit path. Never use `git add -A` or `git add .`, and never stage files you didn't touch (other work, local scratch files such as `plan*.md`).
- If the staged changes are unrelated to each other, split them into separate commits, one message each.
- Don't bypass hooks (`--no-verify`) and don't amend or rewrite commits you didn't make unless asked.
- Report the commit hash and message when done.
