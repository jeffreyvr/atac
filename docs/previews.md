# Previews

A preview is a running copy of your app with a task's changes in it, so you can try them before you merge. Each task gets its own preview, with its own database and files, so previews never get in each other's way.

Previews need Docker on the server. The installer can install it for you.

## Set up a project for previews

ATAC starts your app with Docker Compose. Add a file called `.atac/compose.yaml` to your project, or use your existing `compose.yaml`, and add an `x-atac` block that tells ATAC which service to show:

```yaml
services:
  web:
    build: .
    volumes: ["./:/app"]
  db:
    image: postgres:17

x-atac:
  preview:
    service: web       # the service that serves your app
    port: 8000         # the port your app listens on inside that service
    setup: ./setup.sh  # optional: runs once, after the first start
    health: /          # optional: the page ATAC waits for before it opens the preview
```

You don't have to write this yourself. On a task's Preview tab, choose Set up with an agent. ATAC starts a task where an agent writes the file and checks that the preview starts.

### Starter templates

ATAC comes with templates in [`packages/server/templates/previews`](../packages/server/templates/previews). Copy a template's files into your project's `.atac/` folder, then follow the notes at the top of its `compose.yaml`:

| Template | For |
| --- | --- |
| [`laravel`](../packages/server/templates/previews/laravel) | Laravel with Vite assets and MySQL |
| [`node`](../packages/server/templates/previews/node) | A Vite dev server, Next.js, or another Node server |
| [`django`](../packages/server/templates/previews/django) | Django with Postgres |

### How ATAC runs your Compose file

- **Every task gets its own copy.** ATAC runs `docker compose up -d --build` in the task's worktree under its own project name, `atac-<task>`. Containers, networks, and named volumes belong to that task, and ATAC deletes them when you merge or discard the task.
- **ATAC publishes one port.** It removes every `ports` mapping and `container_name` from the file, and publishes only `port` of `service` on the server's loopback address. The browser reaches the app through ATAC's proxy.
- **ATAC sets these variables:**

  | Variable | Value | Where |
  | --- | --- | --- |
  | `ATAC_PREVIEW_URL` | The address the browser uses, such as `https://<task>.preview.example.com` | Every service, and `${ATAC_PREVIEW_URL}` in the Compose file |
  | `ATAC_UID`, `ATAC_GID` | The user and group ATAC runs as | `${ATAC_UID}` in the Compose file |
  | Your secrets | Their values | Every service, `${NAME}` in the Compose file, and build args |

- **The proxy forwards how the browser connected.** The app gets `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-Port`. Behind a TLS proxy on the same machine, such as Caddy, these say `https` and the public host. Tell the framework to trust the proxy, or set its base URL from `ATAC_PREVIEW_URL`. Otherwise the app builds `http://` links on an `https` page, and the browser blocks them as mixed content.

### Conventions

Follow these so that previews start quickly and leave the worktree clean:

- **Mount the worktree.** Mount the task's checkout into the app's container, such as `..:/app` from `.atac/compose.yaml`. Code changes then show up without a rebuild.
- **Keep dependencies in named volumes.** Mount `vendor`, `node_modules`, and similar folders as named volumes, or install them in the image. The worktree then holds no dependencies, and the container builds them for Linux. Docker creates an empty folder in the worktree where each volume is mounted. That folder is harmless.
- **Run as ATAC's user.** Set `user: "${ATAC_UID:-1000}:${ATAC_GID:-1000}"` on services that write to the worktree. ATAC's user then owns the files the app creates, such as logs, caches, uploads, and `.env`, so ATAC can commit and delete them.
- **Leave no root-owned files in the worktree.** A container that runs as root and writes to the mounted worktree leaves files that ATAC can't remove when it closes the task.
- **Give named volumes to that user.** A new named volume belongs to root. The templates add a short `volumes-init` service that runs `chown` on the volumes before the app starts.
- **Set a home folder.** ATAC's user has no home folder in most images. Set `HOME=/tmp`, or point tools at writable folders, such as `COMPOSER_HOME` and `npm_config_cache`.
- **Listen on all interfaces.** The app must listen on `0.0.0.0` inside its container, not on `localhost`.

### Pitfalls

- **`php artisan serve` hides environment variables.** It passes only a few variables to the PHP server it starts, so `APP_URL`, `ATAC_PREVIEW_URL`, and your secrets never reach the app. Run the same server directly instead: `cd public && php -S 0.0.0.0:8000 ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php`. The Laravel template does this.
- **Laravel doesn't trust proxies by default.** Add `$middleware->trustProxies(at: '*')` in `bootstrap/app.php`, and set `APP_URL` and `ASSET_URL` to `${ATAC_PREVIEW_URL}`.
- **A stray `public/hot` file breaks Laravel's assets.** If the file is left over from `npm run dev` on a laptop, Laravel points assets at `localhost:5173`. Delete it in `setup`, then build the assets.
- **Vite rejects unknown host names.** Vite 4.5.6, 5.4.12, 6.0.9 and later check the host name. Set `server: { allowedHosts: true }` in the Vite config, and start Vite with `--host 0.0.0.0`.
- **Django checks the host and the origin.** Set `ALLOWED_HOSTS`, `CSRF_TRUSTED_ORIGINS`, and `SECURE_PROXY_SSL_HEADER` from `ATAC_PREVIEW_URL`. The Django template shows how.
- **Rails blocks unknown host names in development.** Add the preview's host to `config.hosts`.
- **A second server is out of reach.** ATAC publishes one port, so the browser can't reach a second server, such as a separate Vite dev server for a Laravel app. Build assets in `setup`, or let the main server proxy to the second one.
- **`setup` runs once.** It runs after the first start and doesn't run again when the preview restarts. Make it safe to run again anyway, because a failed first start runs it again.

## Open a preview

Open a task and go to its Preview tab, then start the preview. Previews are private: only browsers signed in to ATAC can open them.

On a server, previews work best with their own domain, such as `*.preview.example.com` pointing at ATAC. Each preview then gets an address like `https://<task>.preview.example.com`.

Merging or discarding a task deletes its preview, including its data.

## Share a preview

To show a feature to someone without an ATAC account, open the task's Preview tab, choose Share, pick how long the link lasts, and choose Create link. The link lasts 1 hour, 1 day or 7 days, and 1 day is the default. Anyone with the link can open the preview until the link expires or you revoke it. Revoking a link stops it at once, even for visitors who already opened it. Merging or discarding the task deletes its links.

A link opens only that task's preview. Visitors don't get an ATAC session, so they can't open ATAC, its API or its WebSocket, and ATAC doesn't pass the link's key on to the app.

Sharing needs a preview domain that the visitor can reach. If ATAC runs at `https://atac.example.com` and `*.preview.atac.example.com` points at it with a valid certificate, ATAC finds that domain by itself. Otherwise set `ATAC_PREVIEW_DOMAIN`. Settings, under Previews, shows the preview domain ATAC uses, or what it checked and what's missing. Previews on `*.localhost`, or on ATAC's own address, open only on your own devices, so ATAC doesn't offer sharing there.

Debug pages can show the preview's environment variables, including your secrets, to anyone with the link. Laravel's error page is one example. Turn them off for shared previews in the `x-atac` block:

```yaml
x-atac:
  preview:
    service: web
    port: 8000
    share:
      environment:
        APP_DEBUG: "false"
```

ATAC sets these variables in every service while at least one link is active. Creating the first link restarts a running preview with them. They stay until the preview's next start after the last link is gone.

## Secrets

Some apps need a license key or an API key to run. Add them under Secrets on the Preview tab, or wait for an agent to ask: it shows a form in the chat where you fill them in.

Agents only see the names of your secrets, never their values. The preview gets them as environment variables, and its logs show `[NAME]` instead of the value. Restart a running preview after you change a secret.

ATAC checks secrets of the kinds it knows before it saves them, and says what's wrong:

- **GitHub tokens.** ATAC treats `GH_TOKEN`, `GITHUB_TOKEN`, and any value that starts with `ghp_` or `github_pat_` as a GitHub token. The check confirms that GitHub accepts the token, and that the token can read each GitHub repository that `composer.json` or `package.json` installs from. If `.npmrc` uses GitHub Packages, the check confirms that the token is a classic token with the `read:packages` scope, because GitHub Packages accepts no other kind.
- **`COMPOSER_AUTH`.** The check confirms that it's valid JSON, and checks the GitHub token in it.
- **npm tokens.** For values that start with `npm_`, the check confirms that npm accepts them.

If GitHub or npm doesn't answer, ATAC saves the secret without checking it.

### Your GitHub token for private packages

If the project installs private Composer or npm packages from GitHub, turn on **Give previews my GitHub token as GH_TOKEN** under Secrets. The project's previews then get the GitHub token ATAC uses as `GH_TOKEN`, so the Compose file can set `COMPOSER_AUTH: '{"github-oauth": {"github.com": "${GH_TOKEN}"}}'`, or reference the token from `.npmrc`. The setting is off by default and applies only to that project. While it's on, any code in the project's previews, including its dependencies, can act on GitHub as you. If the project has its own `GH_TOKEN` secret, previews use that secret instead.

## What agents can do with a preview

Agents work with the preview through ATAC's tools:

| Tool | What it does |
| --- | --- |
| `start_preview` | Starts the preview after you approve it. |
| `restart_preview` | Stops the preview and starts it again, which rebuilds it. |
| `screenshot_preview` | Takes a screenshot, and lists console errors and failed or blocked requests. With `public`, it opens the preview's public address signed in, as your browser does. |
| `fetch_preview` | Sends a request through the proxy, signed in, as your browser would. |
| `preview_logs` | Reads ATAC's start log and the containers' logs. |
| `request_secrets` | Asks you for secrets in a form. |

Screenshots need Chrome or Chromium on the server. On Linux, the installer installs Playwright's headless Chromium and its system libraries when you choose Docker for previews. Without a Chrome that starts, ATAC runs Chrome in Docker, which is slower. If Playwright's Chromium is installed but can't start, ATAC says so when it starts. Install the libraries that Chromium needs with `sudo npx playwright install-deps chromium`.
