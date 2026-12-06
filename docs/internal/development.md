# Development

## Setup and commands

Use the Bun and Node versions in [mise.toml](../../mise.toml) and [package.json](../../package.json), and Git. Bun installs packages, runs scripts, and bundles; the server itself always runs on Node. Run commands from the repository root; Turborepo owns workspace orchestration. Don't mix npm, Yarn, or pnpm into the workflow unless external tooling requires it.

```sh
bun install
bun run dev:desktop  # Electron with a local API
bun run dev:server   # Local API and Vite browser UI
bun run build
```

The development server keeps its data in `~/.supernova-dev`, never in the installed app's `~/.supernova`; set `SUPERNOVA_HOME` to use another folder. One server runs per data folder: a second one on the same folder refuses to start.

## Verification

Choose checks that prove the changed behavior. Start with affected tests and broaden for shared boundaries or cross-package changes. Fix regressions introduced by the task, rerun affected checks, and report unrelated failures separately.

Root verification commands:

```sh
bun run test
bun run typecheck
bun run lint
bun run prettier
```

`bun run prettier` checks workspace code and scripts; it does not cover root Markdown or `docs/`. For documentation changes, check changed Markdown with the installed formatter from the repository root:

```sh
bun x --no-install prettier --check AGENTS.md README.md 'docs/**/*.md'
```

Check local links and references after moving documents. Documentation-only edits do not require runtime tests unless they change executable examples or release procedures.

Test commands, described in [Testing](testing.md):

```sh
bun run test           # unit and integration
bun run test:e2e       # behavior E2E
bun run test:timeline  # timeline visual, only after timeline changes
```

## Borrowed and ported Pi code

Supernova depends on Pi's coding agent only to load Pi extensions (`features/extensions/`), which Chord plugins will replace. Supernova is its own product, not a Pi interface. Where Pi solved something well, Supernova takes it and makes it its own:

- **Borrowed formats:** `settings.json` (`settings/natives/settings-files.ts`) and `models.json` (`providers/lib/custom/file.ts`, `values.ts`, `merge.ts`) use Pi's keys and logic because Pi's team designed them well, not to stay compatible with Pi. They are Supernova's files: [Settings](../settings.md) and [Models](../models.md) are their reference, and a change to either updates that page. Their headers name the Pi file and commit they were taken from, so a Pi improvement is easy to find and weigh, but nothing obliges Supernova to follow one.
- **Ported code:** where matching Pi's exact behavior is the point, the file says `Ported from Pi` with the upstream file and commit: the pi.dev catalog (`providers/lib/catalog.ts`), the HTTP dispatcher (`lib/http.ts`) and the system prompt (`chat/lib/prompt/system-prompt.ts`).

Pi's copyright is in the root `LICENSE`.

The ported code tracks upstream. When you bump `@earendil-works/pi-ai` and `@earendil-works/pi-durable`:

1. List the ports and borrowings with `grep -rlE "Ported from Pi|borrowed from Pi" packages/agent-runtime/src`. In `.context/pi`, diff the upstream file each header names between the recorded tag and the new one: `git diff v1.5.1 v<new> -- packages/coding-agent/src/core/model-config.ts`, and so on.
2. Port the changes that apply to ported code. For borrowed formats, take a change only if Supernova wants it, and document it in the user guide. Move the headers' version and commit.
3. Run the suites; `models.json` behavior is covered by `tests/integration/features/providers/`.

pi.dev serves the catalog for the version in the User-Agent, which is the bundled `pi-ai`'s, so a `pi-ai` bump is also what moves Supernova to newer catalogs.
