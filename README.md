<p align="center">
  <img src="packages/web/assets/icon.png" alt="Supernova logo" width="80" />
</p>

<h1 align="center">Supernova</h1>

<p align="center">
  A fast, minimal desktop app for coding agents.<br />
  Built on <a href="https://github.com/earendil-works/pi/tree/main/packages/durable">Pi Durable</a>, with obsessive attention to detail.
</p>

<p align="center">
  <a href="https://github.com/mattiacerutti/supernova/releases/latest"><strong>Download for macOS, Windows or Linux</strong></a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/assets/supernova-desktop.png" alt="Supernova desktop workspace" width="100%" />
</p>

## Install

[Download Supernova](https://github.com/mattiacerutti/supernova/releases/latest) for macOS, Windows or Linux.

Open **Settings → Providers** to connect Anthropic, OpenAI, Google or OpenRouter. You can also [use a local model](docs/models.md). Choose a model and thinking level in the composer.

Supernova picks up your project’s `AGENTS.md` and `.agents/skills/` automatically. See [Configuration](docs/configuration.md) for lookup paths and [Settings](docs/settings.md) for defaults.

## Development

To run Supernova from source, install [Bun](https://bun.sh) 1.4.4, Node.js 24 and Git.

```bash
git clone https://github.com/mattiacerutti/supernova.git
cd supernova
bun install
bun run dev:desktop
```

The full test suite also needs [fd](https://github.com/sharkdp/fd) on your `PATH`.

```bash
bun run build
bun run lint
bun run typecheck
bun run test
bun run test:e2e
```

For a tour of the codebase, start with [Architecture](docs/internal/architecture.md). See [AGENTS.md](AGENTS.md) for engineering conventions and [the internal guides](docs/internal) for details.

## License

[MIT](LICENSE)
