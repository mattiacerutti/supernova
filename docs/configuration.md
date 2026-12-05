# Configuration

Supernova runs agents on Pi's libraries: `pi-ai` for providers and models, `pi-durable` for the engine and its coding tools. It reads its own configuration, in Pi's formats where Pi has one. Everything lives on the machine that runs the Supernova server.

## Where things are

```text
~/.supernova/                    the data folder (SUPERNOVA_HOME); development uses ~/.supernova-dev
  settings.json  models.json     the files you edit
  server/  sessions/             Supernova's own data, in its stores; do not edit
  checkpoints/  worktrees/
  extensions/                    installed Pi packages
```

Sign-ins are kept in Supernova's server store, not in a file. Connect and disconnect providers in Settings. A provider's environment variable, such as `OPENAI_API_KEY`, still works and is used when no sign-in is stored.

## Settings

`~/.supernova/settings.json` holds the global settings, and `<project>/.supernova/settings.json` a project's, which override the global ones key by key. Both may contain `//` comments and trailing commas. A change applies to the next turn of every open session, without reopening it, except `httpProxy` and `httpIdleTimeoutMs`, which apply after restarting the server, and `shellPath`, which applies when a session opens. A setting Supernova reads must have the type Pi gives it, and other keys, Pi's included, are ignored. If an edit breaks a file, by its syntax or such a type, Supernova keeps the last settings it read and logs the error; a file that is invalid when the server starts stops the start, naming the setting.

The keys and their meanings are Pi's ([settings reference](https://pi.dev/docs/latest/settings.md)). Supernova reads these, and not the older names Pi still accepts (`queueMode`, `websockets`, `retry.maxDelayMs`):

| Setting                          |
| -------------------------------- |
| `defaultProvider`                |
| `defaultModel`                   |
| `defaultThinkingLevel`           |
| `modelThinkingLevels`            |
| `thinkingBudgets`                |
| `compaction.enabled`             |
| `compaction.reserveTokens`       |
| `compaction.keepRecentTokens`    |
| `retry.enabled`                  |
| `retry.maxRetries`               |
| `retry.baseDelayMs`              |
| `retry.provider.timeoutMs`       |
| `retry.provider.maxRetries`      |
| `retry.provider.maxRetryDelayMs` |
| `transport`                      |
| `httpProxy`                      |
| `httpIdleTimeoutMs`              |
| `websocketConnectTimeoutMs`      |
| `shellPath`                      |
| `shellCommandPrefix`             |
| `images.autoResize`              |

## Models

Supernova offers `pi-ai`'s built-in providers. Their model lists update from [pi.dev](https://pi.dev/models) about every four hours; the last list is kept, so models stay available offline. pi.dev changes only a model's description (its name, limits and prices), never where its requests go.

`~/.supernova/models.json` adds providers, such as a local model server, and changes built-in ones, in Pi's format ([models reference](https://pi.dev/docs/latest/models.md)): custom providers and models, `modelOverrides`, `compat`, `headers`, and `apiKey` values from environment variables (`$NAME`) or commands (`!command`). It is read again each time the model list opens. Project folders' `models.json` files are not read.

## Instructions and skills

Supernova reads instructions and skills from the standard Agent Skills locations only:

- **Instructions:** `~/.agents/AGENTS.md`, then `AGENTS.md` in the project's folder and each folder above it, outermost first. A folder without `AGENTS.md` uses its `CLAUDE.md`.
- **Skills:** `~/.agents/skills/`, and `.agents/skills/` in the project's folder and each folder above it, up to the repository's root. Select one in the composer with `$`.

Changes show in sessions opened after them. Supernova never writes to these locations.

## Pi extensions and packages

Supernova still loads Pi extensions and packages, for now: Supernova plugins will replace them. The `packages` and `extensions` settings list them, as in Pi; packages are installed into `~/.supernova/extensions`. Settings → Extensions → Update updates the global packages and reloads them in open sessions.

Extensions run without a terminal, as Pi does in print mode (`pi -p`): `ctx.hasUI` is false, dialogs answer "no", and commands, shortcuts, flags and message renderers are accepted but never shown. Tools, providers (`pi.registerProvider`, including OAuth logins) and these events work: `session_start`, `session_shutdown`, `before_agent_start` (its result is not applied), `agent_start`, `agent_end`, `agent_settled`, `turn_start`, `turn_end`, `message_start`, `message_end`, `context`, `tool_call`, `tool_result`, `tool_execution_start`, `tool_execution_end`, `session_before_compact`. Others, and what is not shown, are reported in the session. Extensions run with the server's permissions.

## Not supported

- Prompt templates, `SYSTEM.md` and `APPEND_SYSTEM.md`. Supernova's own system prompt is used.
- Themes and Pi's terminal interface: Supernova has its own.
- There is no sandbox. The agent runs commands with the server's permissions.
