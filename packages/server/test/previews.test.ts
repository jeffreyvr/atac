import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { startServer } from "../src/server.ts";

const hasDocker = Bun.spawnSync(["docker", "compose", "version"]).exitCode === 0 && Bun.spawnSync(["docker", "info"]).exitCode === 0;

describe.skipIf(!hasDocker)("previews", () => {
  const root = mkdtempSync(join(tmpdir(), "atac-preview-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "www/cgi-bin"), { recursive: true });
  writeFileSync(join(repo, "www/index.html"), "hello preview\n");
  writeFileSync(join(repo, "www/cgi-bin/cookies"), '#!/bin/sh\necho "Content-Type: text/plain"\necho\necho "cookies=$HTTP_COOKIE"\n');
  chmodSync(join(repo, "www/cgi-bin/cookies"), 0o755);
  writeFileSync(
    join(repo, "compose.yaml"),
    `services:
  web:
    image: busybox
    container_name: fixed-web
    command: ["httpd", "-f", "-p", "8000", "-h", "/app/www"]
    volumes: ["./:/app"]
    ports: ["8000:8000"]
  cache:
    image: busybox
    command: ["sleep", "3600"]
    ports: ["16379:6379"]
x-atac:
  preview:
    service: web
    port: 8000
    setup: echo "$ATAC_PREVIEW_URL" > /tmp/url && cp /tmp/url /app/www/url.txt && echo "key is $LICENSE_KEY"
    health: /
`,
  );

  let app: ReturnType<typeof startServer>;
  let base = "";
  let cookie = "";
  const tasks: string[] = [];

  afterAll(async () => {
    for (const id of tasks) await app.previews.destroy(id);
    app.stop();
    rmSync(root, { recursive: true, force: true });
  }, 60_000);

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, redirect: "manual", headers: { cookie, origin: base, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { res, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text() };
  };

  const viaPreview = (url: string, headers: Record<string, string> = {}) => {
    const u = new URL(url);
    return fetch(`${base}${u.pathname}${u.search}`, { redirect: "manual", headers: { host: u.host, ...headers } });
  };

  async function startPreview(start = true, from?: string): Promise<{ id: string; url: string }> {
    const [project] = (await call("GET", "/api/projects")).body;
    const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "preview me", start })).body;
    tasks.push(task.id);
    expect((await call("GET", `/api/tasks/${task.id}/preview`)).body.status).toBe("stopped");
    const headers = { cookie, origin: from ? `http://${from}` : base, ...(from && { host: from }) };
    expect((await (await fetch(`${base}/api/tasks/${task.id}/preview/start`, { method: "POST", headers })).json()).status).toBe("starting");
    const end = Date.now() + 120_000;
    let preview: any;
    while (Date.now() < end) {
      preview = (await call("GET", `/api/tasks/${task.id}/preview`)).body;
      if (preview.status !== "starting") break;
      await Bun.sleep(500);
    }
    if (preview.status !== "running") throw new Error(`preview ${preview.status}: ${preview.error}\n${(await call("GET", `/api/tasks/${task.id}/preview/logs`)).body}`);
    return { id: task.id, url: preview.url };
  }

  test("a task's preview runs its own Compose project behind an authenticated proxy", async () => {
    await git(repo, ["init", "-q", "-b", "main"]);
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    app = startServer({
      dataDir: join(root, "data"),
      host: "127.0.0.1",
      port: 0,
      localToken: "t",
      agents: [
        { id: "fake", name: "Fake", command: [process.execPath, join(import.meta.dir, "fake-agent.ts")] },
        { id: "setup", name: "Setup", command: [process.execPath, join(import.meta.dir, "setup-agent.ts")] },
      ],
    });
    base = `http://127.0.0.1:${app.server.port}`;
    cookie = (await fetch(`${base}/auth/local?token=t`, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
    const project = (await call("POST", "/api/projects", { path: repo })).body;
    await call("POST", `/api/projects/${project.id}/secrets/LICENSE_KEY`, { value: "lic-$HOME-'quoted'" });

    const first = await startPreview();
    const env = (service: string) =>
      Bun.spawnSync(["docker", "compose", "-p", `atac-${first.id}`, "exec", "-T", service, "printenv", "LICENSE_KEY"]).stdout.toString().trim();
    expect(env("web")).toBe("lic-$HOME-'quoted'");
    expect(env("cache")).toBe("lic-$HOME-'quoted'");
    expect(readFileSync(join(root, "data/previews", first.id, "override.yaml"), "utf8")).not.toContain("lic-");
    const previewLog = (await call("GET", `/api/tasks/${first.id}/preview/logs`)).body as string;
    expect(previewLog).toContain("key is [LICENSE_KEY]");
    expect(previewLog).not.toContain("lic-");
    expect(first.url).toBe(`http://${first.id}.localhost:${app.server.port}`);

    expect((await viaPreview(first.url, { cookie })).status).toBe(401);

    const open = await call("GET", `/api/tasks/${first.id}/preview/open`);
    expect(open.res.status).toBe(302);
    const login = await viaPreview(open.res.headers.get("location")!);
    expect(login.status).toBe(302);
    const previewCookie = login.headers.get("set-cookie")!.split(";")[0]!;
    expect((await viaPreview(open.res.headers.get("location")!)).status).toBe(401);

    const both = `${cookie}; ${previewCookie}; app_cookie=1`;
    const home = await viaPreview(first.url, { cookie: both });
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("hello preview\n");
    expect((await (await viaPreview(`${first.url}/cgi-bin/cookies`, { cookie: both })).text()).trim()).toBe("cookies=app_cookie=1");
    expect(readFileSync(join(root, "data/worktrees", first.id, "www/url.txt"), "utf8").trim()).toBe(first.url);

    const second = await startPreview(true, `atac.localhost:${app.server.port}`);
    expect(second.url).toBe(`http://${second.id}.atac.localhost:${app.server.port}`);
    const secondLogin = await viaPreview((await call("GET", `/api/tasks/${second.id}/preview/open`)).res.headers.get("location")!);
    expect((await viaPreview(second.url, { cookie: secondLogin.headers.get("set-cookie")!.split(";")[0]! })).status).toBe(200);

    await call("POST", `/api/tasks/${first.id}/discard`);
    const containers = () => Bun.spawnSync(["docker", "ps", "-aq", "--filter", `label=com.docker.compose.project=atac-${first.id}`]).stdout.toString().trim();
    for (let i = 0; i < 40 && containers(); i++) await Bun.sleep(250);
    expect(containers()).toBe("");
    expect((await call("GET", `/api/tasks/${second.id}/preview`)).body.status).toBe("running");
  }, 300_000);

  test("setting up a preview sends failures back to the agent until the preview runs", async () => {
    const site = join(root, "site");
    mkdirSync(join(site, "www"), { recursive: true });
    writeFileSync(join(site, "www/index.html"), "set up by an agent\n");
    const project = (await call("POST", "/api/projects", { path: site, initGit: true })).body;
    const task = (await call("POST", `/api/projects/${project.id}/preview-setup`, { agentId: "setup" })).body;
    tasks.push(task.id);
    expect(task.title).toBe("Set up preview");

    const end = Date.now() + 120_000;
    let events: any[] = [];
    while (Date.now() < end) {
      events = (await call("GET", `/api/tasks/${task.id}/events`)).body;
      if (events.some((e) => e.type === "notice" && e.tone !== "info")) break;
      await Bun.sleep(500);
    }
    const prompts = events.filter((e) => e.type === "prompt");
    expect(prompts).toHaveLength(3);
    expect(prompts[1].label).toContain("attempt 2 of 4");
    expect(prompts[1].text).toContain("docker compose up failed");
    expect(prompts[1].text).toContain("does-not-exist");
    expect(prompts[2].text).toContain("The web container exited");
    expect(prompts[2].text).toContain("can't change directory to '/app/missing'");
    const done = events.findLast((e) => e.type === "notice");
    expect(done.tone).toBe("success");

    const preview = (await call("GET", `/api/tasks/${task.id}/preview`)).body;
    expect(preview.status).toBe("running");
    expect(done.message).toContain(preview.url);
  }, 60_000);

  test("agents screenshot their task's running preview through ATAC's MCP server and share it in the chat", async () => {
    const { id } = await startPreview(false);
    await call("POST", `/api/tasks/${id}/prompt`, { text: "screenshot /" });
    let events: any[] = [];
    for (let end = Date.now() + 90_000; Date.now() < end && !events.some((e) => e.type === "stop"); await Bun.sleep(250))
      events = (await call("GET", `/api/tasks/${id}/events`)).body;
    const reply = events.find((e) => e.update?.sessionUpdate === "agent_message_chunk").update.content.text;
    expect(reply).toMatch(/^Shared: image Screenshot of \/ at 640x480, saved to \/.+\/\.atac\/uploads\/[^/]+-screenshot-home-640x480\.png\. The user sees it in the chat\.$/);
    const media = events.find((e) => e.type === "media");
    expect(media).toMatchObject({ source: "screenshot", caption: "/ at 640×480", attachments: [{ type: "image/png" }] });
    const png = Buffer.from(await (await fetch(`${base}/api/tasks/${id}/uploads/${media.attachments[0].relPath.split("/").pop()}`, { headers: { cookie } })).arrayBuffer());
    // A PNG of the requested size: width and height sit in the IHDR chunk.
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 480]);
    await app.previews.stop(id);
  }, 180_000);

  test("an agent starts its task's preview once the user approves, and waits until it runs", async () => {
    const [project] = (await call("GET", "/api/projects")).body;
    const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "preview", start: false })).body;
    tasks.push(task.id);
    const events = async () => (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];
    const turn = async (text: string) => {
      const before = (await events()).filter((e) => e.type === "stop").length;
      await call("POST", `/api/tasks/${task.id}/prompt`, { text });
      return async () => {
        for (let end = Date.now() + 150_000; Date.now() < end; await Bun.sleep(250)) {
          const all = await events();
          if (all.filter((e) => e.type === "stop").length > before) return all.findLast((e) => e.update?.sessionUpdate === "agent_message_chunk" && e.update.content.type === "text").update.content.text as string;
        }
        throw new Error("the turn didn't end");
      };
    };

    let done = await turn("tool start_preview");
    let ask: any;
    for (let end = Date.now() + 10_000; Date.now() < end && !ask; await Bun.sleep(100)) ask = (await events()).find((e) => e.type === "permission");
    expect(ask.toolCall.title).toBe("Start the preview");
    expect(ask.options.map((o: any) => o.optionId)).toEqual(["start", "always", "no"]);
    await call("POST", `/api/tasks/${task.id}/permission`, { requestId: ask.requestId, optionId: "always" });
    expect(await done()).toStartWith("Shared: The preview is running.");
    const preview = (await call("GET", `/api/tasks/${task.id}/preview`)).body;
    expect(preview.status).toBe("running");
    expect(preview.url).toBe(`http://${task.id}.localhost:${new URL(base).port}`);

    done = await turn("tool start_preview");
    expect(await done()).toStartWith("Shared: The preview is already running.");
    await app.previews.stop(task.id);
    done = await turn("tool start_preview");
    expect(await done()).toStartWith("Shared: The preview is running.");
    expect((await events()).filter((e) => e.type === "permission")).toHaveLength(1);
    await app.previews.stop(task.id);
  }, 400_000);
});
