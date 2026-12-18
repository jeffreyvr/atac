# Develop ATAC

This page is for working on ATAC itself. To use ATAC, start with [Install](install.md).

## Run from source

```sh
bun install
bun run build   # builds the web UI
bun run start   # serves UI and API on http://127.0.0.1:7420
```

On first start the server prints a one-time pairing code and a QR code. Open the URL, enter the code, and create a passkey. To add another device later, run `bun run pair`. `bun packages/server/src/index.ts --help` lists the server's options.

ATAC listens on 127.0.0.1 only. Passkeys need https or localhost, so to open it from another device, put it behind https and pass its public address with `--origin`:

```sh
tailscale serve --bg 7420
bun run start -- --origin https://your-machine.your-tailnet.ts.net
```

Requests from other origins are refused, and every API call needs a passkey session.

To add agents that aren't presets without the UI, set `ATAC_AGENTS`:

```sh
ATAC_AGENTS='[{"id":"gemini","name":"Gemini CLI","command":["gemini","--experimental-acp"]}]' bun run start
```

## Develop

```sh
bun run dev     # server with --watch on :7420, Vite UI with hot reload on :5173
bun run test    # end-to-end tests against a fake ACP agent
```

Tasks on ATAC itself have a preview too: `.atac/compose.yaml` builds the task's worktree and runs a throwaway ATAC with demo projects and threads, signed in already. It rebuilds the UI when the task changes it, so a reload in the Preview tab shows the change. Its data lives only in the container.

## Previews

A preview's address depends on where you reach ATAC:

- With a preview domain such as `preview.example.com`, which needs a wildcard DNS record and certificate pointing at ATAC: `https://<task>.preview.example.com`. Set it with `--preview-domain` or `ATAC_PREVIEW_DOMAIN`. Without either, ATAC checks `preview.<origin host>` when it starts with an https `--origin`. It requests `/__atac/ping` over https from a random host under that domain, and uses the domain when this ATAC answers. It tries six times, 10 seconds apart. Settings, under Previews, shows the domain or the problem ATAC found, and has a button that checks again.
- On the same machine: `http://<task>.atac.localhost:7420`, with no DNS setup. ATAC moves itself from `localhost` to `atac.localhost` when the browser can reach it, so previews share its site and load inside the Preview tab. Safari before macOS 26 can't resolve `*.localhost` names, so there ATAC stays on `localhost`, and local previews need another browser or `--preview-domain`.
- Otherwise ATAC opens a port per preview, which needs ATAC to listen on a reachable address with `--host`.

Each `docker compose` command for a preview gets the project's secrets as environment variables, so `${NAME}` works in the Compose file and its build args. Host ports and container names in the file are ignored, so tasks never collide.

## GitHub

Agents get ATAC's GitHub sign-in as `GH_TOKEN`. Projects cloned over SSH (`git@github.com:…`) push over https with the same sign-in, so the server needs no SSH key. ATAC signs in through its own GitHub OAuth app; to use your own, paste its client ID in Settings, Git & GitHub, or set `ATAC_GITHUB_CLIENT_ID`.

## MCP server

The tools at `/mcp` are `list_projects`, `list_agents`, `list_threads`, `start_thread`, `get_thread`, `wait_for_thread`, which waits up to 110 seconds for the agent to stop working, and `send_message`.

## Errors on devices

The web app sends errors it catches to `POST /api/client-errors`, and the server writes them to its log, so `journalctl -u atac` shows what broke on a device. On a machine without systemd, the log is `~/.atac/atac.log`.

## Layout

- `packages/server`: the `atac` server (Bun). Passkey auth, projects, tasks, git worktrees, and ACP agent processes. State lives in SQLite under `~/.atac`.
- `packages/web`: the React and Tailwind v4 UI, installable as a PWA.
- `packages/shared`: types shared by the server and UI.
- `packages/desktop`: the Tauri app. It bundles the compiled server as a sidecar and signs its window in with a one-time local token. `bun run --cwd packages/desktop dev` needs Rust and the Tauri system libraries.

## Logo and icons

The logo and icons come from `brand/icons.ts`, which draws the Peak (the wordmark's A without its crossbar) and writes `brand/logo.svg`, `brand/app-icon.svg`, `brand/touch-icon.svg` and `packages/web/public/icon.svg`, and inlines the icon in the desktop app's connect and loading screen, `packages/desktop/connect/index.html`. It also writes the splash's drawn Peak, wordmark, and animation into that page and into `packages/web/index.html`, so edit the splash there, not in the pages. After changing it, run `bun brand/icons.ts`, then render the PNGs from `packages/desktop`: `bunx tauri icon ../../brand/app-icon.svg -o <dir>` and copy only the macOS sizes into `src-tauri/icons`, and `bunx tauri icon ../../brand/touch-icon.svg -o <dir> -p 180` for the web app's `apple-touch-icon.png`, which has square corners because iOS rounds them itself. `brand/` also has the ATAC wordmark.

## Build the desktop app

To build it yourself, you need Rust from [rustup.rs](https://rustup.rs) and Xcode's command line tools (`xcode-select --install`). Then, from the repository:

```sh
bun install
bun run --cwd packages/desktop build
```

The app lands in `packages/desktop/src-tauri/target/release/bundle`: `macos/ATAC.app` and a `.dmg`. `bun run --cwd packages/desktop dev` runs it without packaging.

## Release the Mac app

Publishing a release runs `.github/workflows/desktop-release.yml`, which builds the app on an Apple Silicon runner, signs and notarizes it, and attaches `ATAC.dmg` to the release. It also attaches the signed update, `ATAC.app.tar.gz`, and `latest.json`, which the app reads from `releases/latest/download/latest.json`. A release is an `X.Y.Z` tag (a leading `v` works too), and `version` in `package.json` must match it, since the app takes its version from there. To rebuild the app for a release that already exists, run the workflow by hand with its tag.

It needs these repository secrets:

| Secret | What goes in it |
| --- | --- |
| `APPLE_CERTIFICATE` | Your Developer ID Application certificate exported from Keychain Access as a `.p12`, base64-encoded: `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password you gave the `.p12` |
| `APPLE_SIGNING_IDENTITY` | The certificate's name, like `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | The Apple ID email of your developer account |
| `APPLE_PASSWORD` | An app-specific password from [account.apple.com](https://account.apple.com) |
| `APPLE_TEAM_ID` | Your 10-character team ID from the developer account's Membership page |
| `TAURI_SIGNING_PRIVATE_KEY` | The contents of the updater's private key file (see below) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The password you gave that key |

The updater only installs updates signed with your key. Make the key pair once, in `packages/desktop`:

```sh
bun tauri signer generate -w ~/.tauri/atac.key
```

It asks for a password, then writes the private key to `~/.tauri/atac.key` and the public key to `~/.tauri/atac.key.pub`. Put the contents of `atac.key.pub` in `plugins.updater.pubkey` in `packages/desktop/src-tauri/tauri.conf.json` and commit that. Add the contents of `atac.key` as the `TAURI_SIGNING_PRIVATE_KEY` secret and the password as `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep the private key somewhere safe and never commit it: if it's lost, installed apps can't take updates anymore and everyone has to download the app again. The workflow stops if the public key is still the placeholder.

`bun run --cwd packages/desktop build` doesn't make update archives, so it works without the key. `release` does, and needs `TAURI_SIGNING_PRIVATE_KEY` set.
