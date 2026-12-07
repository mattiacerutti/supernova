# Configure Supernova

Supernova keeps everything on the machine that runs its server. When you use Supernova from another machine, every path on this page is on the server's machine.

Connect providers and change common preferences in **Settings**. Edit the files below for everything else.

## Where your files live

```text
~/.supernova/
  settings.json    your settings: see Settings
  models.json      your providers and models: see Models
```

Everything else in this folder is Supernova's own data, including your sessions, sign-ins, and checkpoints. Don't edit or delete it.

Set `SUPERNOVA_HOME` to use a different folder.

## Sign in to a provider

Open **Settings → Providers** and connect a provider with its sign-in or an API key. A provider's environment variable, such as `OPENAI_API_KEY`, also works and is used when you haven't connected the provider in Settings.

To connect a local model server or an endpoint Supernova doesn't include, see [Models](models.md).

## Give the agent instructions and skills

Supernova reads the standard Agent Skills locations:

| What         | Where Supernova looks                                                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructions | `~/.agents/AGENTS.md`, then `AGENTS.md` in the project folder and each folder above it, outermost first. A folder without `AGENTS.md` uses its `CLAUDE.md`. |
| Skills       | `~/.agents/skills/`, and `.agents/skills/` in the project folder and each folder above it, up to the repository root.                                       |

Type `$` in the composer to pick a skill. Changes apply to sessions you open afterwards. Supernova never writes to these files.
