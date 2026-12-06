# Documentation

- `docs/` is for people using Supernova: setup, configuration, workflows, and limitations. No contributor tooling or implementation details.
- `docs/internal/` is for building it: guarantees, ownership, decisions and their reasons, and procedures.
- `AGENTS.md` is the only always-loaded file: what checks cannot catch and applies to every task. Area judgment goes in the area's guide; a procedure an agent follows for one kind of task goes in a skill under `.agents/skills/`. Don't add package-level `AGENTS.md` files.

## What earns a place

Write down only what a contributor would otherwise get wrong and no check catches. Before adding or keeping a rule, try these first, in order:

1. **It restates code, types, or scripts.** Delete it and link the owning file.
2. **A check could enforce it.** Write the lint rule, type, or test, with a message that names the fix; prove it fails on a real violation; then delete the prose. Lint rules shared by every package live in `eslint.shared.mjs`.
3. **It needs judgment.** Keep it short, in its one home, with an example of the failure it prevents.

Never delete a safety, recovery, or security guarantee because it looks like implementation detail; delete it only once a check enforces it.

## Maintaining it

- Give each subject one home and link to it. When behavior changes, rewrite the affected section; don't append a second account.
- When code and docs disagree, tell a stale description (fix the doc) from a guarantee the code violates (fix the code, or flag it).
- Keep plans, research notes, and work logs out of the repository's docs.
- When moving or renaming a page or heading, update its incoming links. `bun run prettier` fails on unformatted Markdown.

Use plain, short sentences that address the reader. State the rule, then the reason only when it adds information.
