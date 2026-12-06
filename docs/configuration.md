# Configuration

Supernova runs agents on Pi's libraries: `pi-ai` for providers and models, `pi-durable` for the engine and its coding tools. Everything lives on the machine that runs the Supernova server.

## Where things are

```text
~/.supernova/                    the data folder (SUPERNOVA_HOME); development uses ~/.supernova-dev
  settings.json  models.json     the files you edit
  server/  sessions/             Supernova's own data, in its stores; do not edit
  checkpoints/  worktrees/
  extensions/                    installed Pi packages
```

Sign-ins are kept in Supernova's server store, not in a file. Connect and disconnect providers in Settings. A provider's environment variable, such as `OPENAI_API_KEY`, still works and is used when no sign-in is stored.

## Settings and models

- [Settings](settings.md): `settings.json`, globally and per project. The default model, compaction, retries, the network and the shell.
- [Models](models.md): `models.json`. Providers of your own, such as a local model server, and changes to built-in ones.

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
