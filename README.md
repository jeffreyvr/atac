# ATAC

> **Minister:** Are you aware of our ATAC system, 007?
>
> **Bond:** ATAC, sir? Automatic Targeting Attack Communicator. Uses an ultra-low frequency coded transmitter to order our submarines to launch ballistic missiles.
>
> **Minister:** Wrong, Bond. It's a cloud based workspace for AI coding agents. It stands for Agent Terminal And Code.
>
> **Bond:** Oh.

ATAC is a workspace for coding agents that runs in the cloud. Use it from a browser, your phone, or the desktop app. It uses a worktree workflow, which allows you to easily review the changes and spin up preview environments using Docker.

## Install

You can run ATAC on a VPS, your Mac or basically any Linux machine. You can install everything easily via the below command.

```sh
curl -fsSL https://raw.githubusercontent.com/jeffreyvr/atac/main/install.sh | bash
```

After installation it prints a code to pair your first device.

### Updates

ATAC installs the newest release and checks for a new one once a day.

## Run from source

```sh
bun install
bun run build   # builds the web UI
bun run start   # serves UI and API on http://127.0.0.1:7420
```

On first start the server prints a one-time pairing code and a QR code. Open the URL, enter the code, and create a passkey. To add another device later, run `bun run pair`.

Agents use your own logins. Claude Code works out of the box once `claude` is signed in on the server; add others that speak ACP (Agent Client Protocol) with `ATAC_AGENTS`:

```sh
ATAC_AGENTS='[{"id":"gemini","name":"Gemini CLI","command":["gemini","--experimental-acp"]}]' bun run start
```

## Reach it from your phone

Passkeys need HTTPS, so put the server behind something that terminates TLS and tell ATAC its public URL:

```sh
tailscale serve --bg 7420
bun run start -- --origin https://your-machine.your-tailnet.ts.net
```

ATAC only listens on 127.0.0.1 by default. Requests from any other origin are refused, and every API call needs a passkey session.

## Preview a task

Each task can run its own copy of the app with Docker Compose, from the task's worktree, with its own containers, network, and volumes. ATAC knows nothing about frameworks. A project opts in with an `x-atac` block in `.atac/compose.yaml` or its own `compose.yaml`:

```yaml
services:
  web:
    build: .
    volumes: ["./:/app"]
  db:
    image: postgres:17

x-atac:
  preview:
    service: web       # the container that serves the preview
    port: 8000         # its port inside the container
    setup: ./setup.sh  # optional, runs once inside `service` after the first start
    health: /          # optional, the path ATAC waits for before showing the URL
```

ATAC sets `ATAC_PREVIEW_URL` in the preview service, so the app can use it as its base URL.

Previews that need real secrets, such as license keys for a private package registry or API keys, get them from the project's secrets. An agent asks for them with the `request_secrets` tool, which shows a form in the chat; you can also add them under Secrets on the Preview tab. ATAC keeps the values in its database, outside every worktree, and agents only see the names. Each `docker compose` command for a preview gets them as environment variables, so `${NAME}` works in the Compose file and its build args, and every service gets them in its environment. Preview logs show `[NAME]` in place of a value. Restart a running preview to pick up changes. Host ports and container names in the file are ignored, so tasks never collide. Merging or discarding a task deletes its preview, including volumes.

Previews are private. Open them from the task's Preview tab, which signs that browser in to the preview. Their address depends on where you reach ATAC:

- With `--preview-domain preview.example.com` (a wildcard DNS record and certificate pointing at ATAC): `https://<task>.preview.example.com`.
- On the same machine: `http://<task>.atac.localhost:7420`, with no DNS setup. ATAC moves itself from `localhost` to `atac.localhost` when the browser can reach it, so previews share its site and load inside the Preview tab. Safari before macOS 26 can't resolve `*.localhost` names, so there ATAC stays on `localhost`, and local previews need another browser or `--preview-domain`.
- Otherwise ATAC opens a port per preview, which needs ATAC to listen on a reachable address with `--host`.

## Connect GitHub

Under Settings, Git & GitHub, ATAC signs in to GitHub with a code you approve on github.com from any device, and sets your commit name and email from the account. A `gh` CLI already signed in on the server works without this. Agents in tasks get the same sign-in as `GH_TOKEN`, so `gh` (which the installer adds) and `git push` to github.com work for them too, such as to read CI logs, issues, and review comments; turn this off there with Let agents use GitHub. Projects cloned over SSH (`git@github.com:…`) push over https with the same sign-in, so the server needs no SSH key for GitHub. ATAC signs in through its own GitHub OAuth app; to use your own instead, paste its client ID there or set `ATAC_GITHUB_CLIENT_ID`.

## Get notified

Turn on Settings, Notifications on each device that should hear when a thread finishes, fails, or needs your answer; tapping one opens the thread. It uses Web Push, so it needs ATAC on https (or localhost), and on iPhone the app added to the Home Screen.

## Connect an assistant

Assistants on other services, such as Grok or Claude, can start threads, follow them, and send follow-ups through ATAC's MCP server at `https://<your ATAC>/mcp`. Create a token per assistant in Settings, Connections, and give the assistant the address with the header `Authorization: Bearer <token>`. A read-only token can list and follow threads but not start them. Merging and discarding stay in the app.

The tools are `list_projects`, `list_agents`, `list_threads`, `start_thread`, `get_thread`, `wait_for_thread` (blocks until the agent stops working, up to 110 seconds), and `send_message`.

## Desktop app

The desktop app either runs its own ATAC on your computer, for projects on that computer with its data in the app's data folder, or connects to your ATAC on another machine. It asks which on first launch, and the Server menu switches later.

To connect to a server, enter its address. Your browser opens the server, where you sign in with your passkey (or pair first) and choose **Sign in the app**. The browser then hands the app a one-time code over `127.0.0.1`, so the app gets its own session without a passkey of its own. The server needs an ATAC new enough to have desktop sign-in.

Download [ATAC.dmg](https://github.com/jeffreyvr/atac/releases/latest/download/ATAC.dmg) for Macs with Apple Silicon, open it, and drag ATAC to Applications. The app checks for a new release when it opens and every few hours after, or when you choose **ATAC › Check for Updates…**. It downloads the update in the background and asks to relaunch; the bundled server and web app update with it, and your projects and tasks stay in the app's data folder. Choose **Later** and the update installs the next time you quit ATAC. Relaunching stops the server on this computer cleanly first. When the app is connected to a remote server, the prompt is a system dialog that leaves the page alone, and that server keeps running. Versions before the updater (0.2.1 and older) need one more manual download.

To build it yourself, you need Rust from [rustup.rs](https://rustup.rs) and Xcode's command line tools (`xcode-select --install`). Then, from the repository:

```sh
bun install
bun run --cwd packages/desktop build
```

The app lands in `packages/desktop/src-tauri/target/release/bundle`: `macos/ATAC.app` and a `.dmg`. `bun run --cwd packages/desktop dev` runs it without packaging.

The logo and icons come from `brand/icons.ts`, which draws the Peak (the wordmark's A without its crossbar) and writes `brand/logo.svg`, `brand/app-icon.svg`, `brand/touch-icon.svg` and `packages/web/public/icon.svg`, and inlines the icon in the desktop app's connect and loading screen, `packages/desktop/connect/index.html`. After changing it, run `bun brand/icons.ts`, then render the PNGs from `packages/desktop`: `bunx tauri icon ../../brand/app-icon.svg -o <dir>` and copy only the macOS sizes into `src-tauri/icons`, and `bunx tauri icon ../../brand/touch-icon.svg -o <dir> -p 180` for the web app's `apple-touch-icon.png`, which has square corners because iOS rounds them itself. `brand/` also has the ATAC wordmark.

### Releasing the Mac app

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

## Develop

```sh
bun run dev     # server with --watch on :7420, Vite UI with hot reload on :5173
bun run test    # end-to-end tests against a fake ACP agent
```

Tasks on ATAC itself have a preview too: `.atac/compose.yaml` builds the task's worktree and runs a throwaway ATAC with demo projects and threads, signed in already. It rebuilds the UI when the task changes it, so a reload in the Preview tab shows the change. Its data lives only in the container.

## Layout

- `packages/server`: the `atac` server (Bun). Passkey auth, projects, tasks, git worktrees, and ACP agent processes. State lives in SQLite under `~/.atac`.
- `packages/web`: the React and Tailwind v4 UI, installable as a PWA.
- `packages/shared`: types shared by the server and UI.
- `packages/desktop`: the Tauri app. It bundles the compiled server as a sidecar and signs its window in with a one-time local token. `bun run --cwd packages/desktop dev` needs Rust and the Tauri system libraries.
