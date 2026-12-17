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

Your app can read its own preview address from the `ATAC_PREVIEW_URL` environment variable.

You don't have to write this yourself. On a task's Preview tab, choose Set up with an agent. ATAC starts a task where an agent writes the file and checks that the preview starts.

## Open a preview

Open a task and go to its Preview tab, then start the preview. Previews are private: only browsers signed in to ATAC can open them.

On a server, previews work best with their own domain, such as `*.preview.example.com` pointing at ATAC. Each preview then gets an address like `https://<task>.preview.example.com`.

Merging or discarding a task deletes its preview, including its data.

## Secrets

Some apps need a license key or an API key to run. Add them under Secrets on the Preview tab, or wait for an agent to ask: it shows a form in the chat where you fill them in.

Agents only see the names of your secrets, never their values. The preview gets them as environment variables, and its logs show `[NAME]` instead of the value. Restart a running preview after you change a secret.
