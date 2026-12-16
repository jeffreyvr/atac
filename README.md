# ATAC: Agent Terminal And Code

A self-hosted place to run coding agents on your own projects, from a browser, your phone, or a desktop app. Each task runs in its own git worktree, and you review the diff before anything reaches your branch.

## Install

On a VPS or your own Linux or Mac machine, one command installs everything ATAC needs (git, Bun, Node.js for the agents, and Docker if you want previews), starts ATAC as a service, and prints a code to pair your first device:

```sh
curl -fsSL https://raw.githubusercontent.com/jeffreyvr/atac/main/install.sh | bash
```

It asks whether to install Docker and which domain to serve on. With a domain pointed at the server, it sets up https with Caddy, which passkeys and notifications need. `atac pair` adds another device.

### Updates

ATAC installs the newest release and checks for a new one once a day. Settings, About & updates shows what changed and updates with one click: it waits until no agent is working, builds the new version, and restarts. If the new version doesn't start, ATAC goes back to the old one and the data it had before. Pick the Main channel there to get every change on `main` instead of releases. From a shell, `atac update` does the same.

A release is a `vX.Y.Z` tag with a GitHub release; bump `version` in `package.json` to match.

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

ATAC sets `ATAC_PREVIEW_URL` in the preview service, so the app can use it as its base URL. Host ports and container names in the file are ignored, so tasks never collide. Merging or discarding a task deletes its preview, including volumes.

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

There is no download yet, so build it yourself. You need Rust from [rustup.rs](https://rustup.rs) and, on a Mac, Xcode's command line tools (`xcode-select --install`). Then, from the repository:

```sh
bun install
bun run --cwd packages/desktop build
```

The app lands in `packages/desktop/src-tauri/target/release/bundle`: `macos/ATAC.app` and a `.dmg` on a Mac. Drag it to Applications. `bun run --cwd packages/desktop dev` runs it without packaging.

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
