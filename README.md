<p align="center"><img src="brand/app-icon.svg" width="160" alt="ATAC app icon"></p>

> **Minister:** Are you aware of our ATAC system, 007?
>
> **Bond:** ATAC, sir? Automatic Targeting Attack Communicator. Uses an ultra-low frequency coded transmitter to order our submarines to launch ballistic missiles.
>
> **Minister:** Wrong, Bond. It's a cloud based workspace for AI coding agents. It stands for Agent Terminal And Code.
>
> **Bond:** Oh.

# ATAC

ATAC is a workspace for coding agents that runs on your own server or computer. Use it from a browser, your phone, or the Mac app. Each task gets its own copy of your code, so you can review an agent's changes and try them in a preview of your app before you merge.

> [!WARNING]
> ATAC is experimental software. It changes often, and things may break between versions. Agents run code on the machine ATAC runs on, so only install it on a machine you're comfortable giving them.

## Install

Run this on a Linux server or a Mac:

```sh
curl -fsSL https://atac.sh/install | bash
```

The installer asks how you'll open ATAC, whether you want previews, and which agents to install. It changes nothing until you say yes. At the end, it shows a link to sign in from your phone or computer.

## Docs

- [Install](docs/install.md): the installer's questions, signing in, notifications, and updates.
- [Agents](docs/agents.md): adding Claude Code, Codex, Grok Build and other agents, and connecting an assistant.
- [Previews](docs/previews.md): trying a task's changes in a running copy of your app.
- [GitHub](docs/github.md): connecting your GitHub account.
- [Desktop app](docs/desktop.md): the Mac app.
- [Development](docs/development.md): working on ATAC itself.

## Report an issue

Found a bug, or did ATAC crash? [Open an issue](https://github.com/jeffreyvr/atac/issues) and say what you did and what happened. Your ATAC version is in Settings, About & updates.

When ATAC crashes, it shows an error screen with a Report an issue button that fills in the details for you.

## Contributors

* [Jeffrey van Rossum](https://github.com/jeffreyvr)
* [All contributors](https://github.com/jeffreyvr/atac/graphs/contributors)

## License

MIT. Please see the [License File](/LICENSE) for more information.
