import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { startServer } from "../src/server.ts";

const hasDocker = Bun.spawnSync(["docker", "compose", "version"]).exitCode === 0 && Bun.spawnSync(["docker", "info"]).exitCode === 0;
const DOMAIN = "preview.test";
const AGENTS = [{ id: "fake", name: "Fake", command: [process.execPath, join(import.meta.dir, "fake-agent.ts")] }];

describe.skipIf(!hasDocker)("sharing a preview", () => {
  const root = mkdtempSync(join(tmpdir(), "atac-share-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "www/cgi-bin"), { recursive: true });
  writeFileSync(join(repo, "www/index.html"), "the app\n");
  writeFileSync(join(repo, "www/cgi-bin/env"), '#!/bin/sh\necho "Content-Type: text/plain"\necho\necho "debug=$APP_DEBUG cookies=$HTTP_COOKIE"\n');
  chmodSync(join(repo, "www/cgi-bin/env"), 0o755);
  writeFileSync(
    join(repo, "compose.yaml"),
    `services:
  web:
    image: busybox
    command: ["httpd", "-f", "-p", "8000", "-h", "/app/www"]
    volumes: ["./:/app"]
    environment:
      APP_DEBUG: "true"
x-atac:
  preview:
    service: web
    port: 8000
    share:
      environment:
        APP_DEBUG: "false"
`,
  );

  let app: ReturnType<typeof startServer>;
  let local: ReturnType<typeof startServer>;
  let base = "";
  let cookie = "";
  let taskId = "";
  let previewHost = "";

  afterAll(async () => {
    if (taskId) await app.previews.destroy(taskId);
    app?.stop();
    local?.stop();
    rmSync(root, { recursive: true, force: true });
  }, 60_000);

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, redirect: "manual", headers: { cookie, origin: base, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { res, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text() };
  };
  const visit = (path: string, visitorCookie = "") => fetch(`${base}${path}`, { redirect: "manual", headers: { host: previewHost, ...(visitorCookie && { cookie: visitorCookie }) } });
  const openLink = async (url: string) => {
    const res = await visit(new URL(url).pathname);
    return { res, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
  };
  const env = async (visitorCookie: string) => (await (await visit("/cgi-bin/env", visitorCookie)).text()).trim();

  test("a link opens the preview for a visitor without ATAC, with the project's sharing environment", async () => {
    await git(repo, ["init", "-q", "-b", "main"]);
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    app = startServer({ dataDir: join(root, "data"), host: "127.0.0.1", port: 0, localToken: "t", previewDomain: DOMAIN, agents: AGENTS });
    base = `http://127.0.0.1:${app.server.port}`;
    cookie = (await fetch(`${base}/auth/local?token=t`, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
    const project = (await call("POST", "/api/projects", { path: repo })).body;
    await call("POST", `/api/projects/${project.id}/secrets/LICENSE_KEY`, { value: "lic-secret" });
    const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "show it", start: false })).body;
    taskId = task.id;
    previewHost = `${taskId}.${DOMAIN}`;

    expect((await call("POST", `/api/tasks/${taskId}/preview/start`)).body.status).toBe("starting");
    expect((await app.previews.settled(taskId)).status).toBe("running");
    const owner = (await visit((await call("GET", `/api/tasks/${taskId}/preview/open`)).res.headers.get("location")!.replace(/^https?:\/\/[^/]+/, ""))).headers.get("set-cookie")!.split(";")[0]!;
    expect(await env(owner)).toBe("debug=true cookies=");

    expect((await visit("/")).status).toBe(401);
    const before = (await call("GET", `/api/tasks/${taskId}/preview/shares`)).body;
    expect(before).toEqual({ available: true, shareEnvironment: { APP_DEBUG: "false" }, links: [] });

    const shared = (await call("POST", `/api/tasks/${taskId}/preview/shares`, { hours: 24 })).body;
    expect(shared.links).toHaveLength(1);
    const link = shared.links[0];
    expect(link.url).toStartWith(`http://${previewHost}/__atac/share/`);
    expect(link.expiresAt - link.createdAt).toBe(24 * 3_600_000);
    expect((await app.previews.settled(taskId)).status).toBe("running");

    const opened = await openLink(link.url);
    expect(opened.res.status).toBe(302);
    expect(opened.res.headers.get("location")).toBe("/");
    expect(opened.res.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax; Max-Age=86\d{3}$/);
    const home = await visit("/", `${opened.cookie}; app_session=1`);
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("the app\n");
    expect(await env(`${opened.cookie}; app_session=1`)).toBe("debug=false cookies=app_session=1");
  }, 300_000);

  test("a visitor can't use ATAC: not its API, its WebSocket, nor another task's preview", async () => {
    const link = (await call("GET", `/api/tasks/${taskId}/preview/shares`)).body.links[0];
    const visitor = (await openLink(link.url)).cookie;

    const api = await fetch(`${base}/api/tasks`, { headers: { cookie: visitor } });
    expect(api.status).toBe(401);
    expect(await api.json()).toEqual({ error: "Sign in first" });
    const created = await fetch(`${base}/api/tasks`, { method: "POST", headers: { cookie: visitor, origin: base, "content-type": "application/json" }, body: "{}" });
    expect(created.status).toBe(401);
    const ws = await fetch(`${base}/ws`, { headers: { cookie: visitor, upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
    expect(ws.status).toBe(401);

    const onPreview = await visit("/api/tasks", visitor);
    expect(onPreview.status).toBe(404);
    expect(await onPreview.text()).not.toContain(taskId);

    const otherTask = (await call("POST", "/api/tasks", { projectId: (await call("GET", "/api/projects")).body[0].id, agentId: "fake", prompt: "show it", start: false })).body;
    const key = visitor.split("=")[1];
    const other = await fetch(`${base}/`, { redirect: "manual", headers: { host: `${otherTask.id}.${DOMAIN}`, cookie: `atac_preview_${otherTask.id}=${key}` } });
    expect(other.status).toBe(410);
    expect((await fetch(`${base}/__atac/share/${link.url.split("/").pop()}`, { redirect: "manual", headers: { host: `${otherTask.id}.${DOMAIN}` } })).status).toBe(410);
    await call("POST", `/api/tasks/${otherTask.id}/discard`);
  }, 60_000);

  test("a revoked link stops working at once, also for visitors who already opened it", async () => {
    const link = (await call("POST", `/api/tasks/${taskId}/preview/shares`, { hours: 1 })).body.links.at(-1);
    const visitor = (await openLink(link.url)).cookie;
    expect((await visit("/", visitor)).status).toBe(200);

    const after = (await call("DELETE", `/api/tasks/${taskId}/preview/shares/${link.id}`)).body;
    expect(after.links.map((l: any) => l.id)).not.toContain(link.id);
    const revoked = await visit("/", visitor);
    expect(revoked.status).toBe(410);
    expect(await revoked.text()).toContain("This link no longer works");
    expect((await openLink(link.url)).res.status).toBe(410);
  }, 60_000);

  test("an expired link stops working and drops out of the list", async () => {
    const link = (await call("GET", `/api/tasks/${taskId}/preview/shares`)).body.links[0];
    const visitor = (await openLink(link.url)).cookie;
    expect((await visit("/", visitor)).status).toBe(200);

    const realNow = app.previewShares.now;
    app.previewShares.now = () => link.expiresAt + 1;
    try {
      expect((await visit("/", visitor)).status).toBe(410);
      expect((await openLink(link.url)).res.status).toBe(410);
      expect((await call("GET", `/api/tasks/${taskId}/preview/shares`)).body.links).toEqual([]);
    } finally {
      app.previewShares.now = realNow;
    }
    expect((await call("POST", `/api/tasks/${taskId}/preview/shares`, { hours: 0 })).res.status).toBe(400);
  }, 60_000);

  test("without a preview domain, sharing explains why it isn't available", async () => {
    local = startServer({ dataDir: join(root, "local"), host: "127.0.0.1", port: 0, localToken: "t", agents: AGENTS });
    const localBase = `http://127.0.0.1:${local.server.port}`;
    const localCookie = (await fetch(`${localBase}/auth/local?token=t`, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
    const post = (path: string, body: unknown) =>
      fetch(localBase + path, { method: "POST", headers: { cookie: localCookie, origin: localBase, "content-type": "application/json" }, body: JSON.stringify(body) });
    const project = await (await post("/api/projects", { path: repo })).json();
    const task = await (await post("/api/tasks", { projectId: project.id, agentId: "fake", prompt: "show it", start: false })).json();
    const sharing = await (await fetch(`${localBase}/api/tasks/${task.id}/preview/shares`, { headers: { cookie: localCookie } })).json();
    expect(sharing.available).toBe(false);
    expect(sharing.reason).toStartWith("Sharing needs a preview domain.");
    const refused = await post(`/api/tasks/${task.id}/preview/shares`, {});
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toStartWith("Sharing needs a preview domain.");
  }, 60_000);
});
