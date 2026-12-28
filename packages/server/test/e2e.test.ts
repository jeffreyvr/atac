import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { startServer } from "../src/server.ts";

const root = mkdtempSync(join(tmpdir(), "atac-test-"));
const repo = join(root, "repo");
await Bun.$`mkdir -p ${repo}`;
writeFileSync(join(repo, "README.md"), "hello\n");
await git(repo, ["init", "-q", "-b", "main"]);
await git(repo, ["add", "-A"]);
await git(repo, ["commit", "-q", "-m", "init"]);

const app = startServer({
  dataDir: join(root, "data"),
  host: "127.0.0.1",
  port: 0,
  localToken: "test-token",
  agents: [{ id: "fake", name: "Fake", command: [process.execPath, join(import.meta.dir, "fake-agent.ts")] }],
});
app.github.ghToken = async () => null;
const base = `http://127.0.0.1:${app.server.port}`;
afterAll(() => {
  app.stop();
  rmSync(root, { recursive: true, force: true });
});

let cookie = "";
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
};

async function until<T>(fn: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await Bun.sleep(50);
  }
  throw new Error("timed out");
}

test("the API refuses requests without a session and from other origins", async () => {
  expect((await call("GET", "/api/projects")).status).toBe(401);
  const bad = await fetch(`${base}/auth/local?token=wrong`, { redirect: "manual" });
  expect(bad.status).toBe(401);
  const ok = await fetch(`${base}/auth/local?token=test-token`, { redirect: "manual" });
  cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
  expect((await call("GET", "/api/projects")).status).toBe(200);
  const cross = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ path: repo }),
  });
  expect(cross.status).toBe(403);
});

test("a device's crash lands in the server log", async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.join(" "));
  try {
    const crash = { message: "TypeError: x is undefined", stack: "at Thread (index.js:1:2)", details: "ATAC 0.2.1\nPage: /tasks/abc" };
    expect((await call("POST", "/api/client-errors", crash)).status).toBe(200);
  } finally {
    console.error = original;
  }
  expect(logged.join("\n")).toContain("TypeError: x is undefined\nATAC 0.2.1\nPage: /tasks/abc\nat Thread (index.js:1:2)");
});

test("a one-time handoff code signs atac.localhost in to the same session", async () => {
  const local = `atac.localhost:${app.server.port}`;
  expect((await call("POST", "/api/auth/handoff")).status).toBe(200);
  const { code } = (await call("POST", "/api/auth/handoff")).body;
  const signedOut = await fetch(`${base}/api/auth/handoff`, { method: "POST", headers: { origin: base } });
  expect(signedOut.status).toBe(401);

  const hop = (c: string, next: string) => fetch(`${base}/auth/handoff?code=${c}&next=${encodeURIComponent(next)}`, { redirect: "manual", headers: { host: local } });
  const res = await hop(code, "/t/abc/files?path=a.md#x");
  expect(res.headers.get("location")).toBe("/t/abc/files?path=a.md#x");
  const moved = res.headers.get("set-cookie")!.split(";")[0]!;
  const state = await fetch(`${base}/api/auth/state`, { headers: { cookie: moved, host: local } });
  expect((await state.json()).authenticated).toBe(true);

  const again = await hop(code, "//evil.example");
  expect(again.headers.get("set-cookie")).toBeNull();
  expect(again.headers.get("location")).toBe("/");
});

test("the desktop app signs in through the browser with a code only it can use", async () => {
  const info = await fetch(`${base}/api/desktop`);
  expect(info.headers.get("access-control-allow-origin")).toBe("*");
  expect((await info.json()).desktopSignIn).toBe(1);

  const verifier = "a-secret-only-the-desktop-app-knows";
  const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("hex");
  const signedOut = await fetch(`${base}/api/auth/desktop`, { method: "POST", headers: { origin: base }, body: JSON.stringify({ challenge }) });
  expect(signedOut.status).toBe(401);
  expect((await call("POST", "/api/auth/desktop", { challenge: "short" })).status).toBe(401);

  const trade = (code: string, v: string) => fetch(`${base}/auth/desktop?code=${code}&verifier=${v}`, { redirect: "manual" });
  const caught = (await call("POST", "/api/auth/desktop", { challenge })).body.code;
  const stolen = await trade(caught, "guess");
  expect(stolen.headers.get("set-cookie")).toBeNull();
  expect(stolen.headers.get("location")).toBe("/");
  expect((await trade(caught, verifier)).headers.get("set-cookie")).toBeNull();

  const { code } = (await call("POST", "/api/auth/desktop", { challenge })).body;
  const res = await trade(code, verifier);
  const desktop = res.headers.get("set-cookie")!.split(";")[0]!;
  expect(desktop).not.toBe(cookie);
  const state = await fetch(`${base}/api/auth/state`, { headers: { cookie: desktop } });
  expect((await state.json()).authenticated).toBe(true);
  expect((await trade(code, verifier)).headers.get("set-cookie")).toBeNull();
});

test("a task runs in its own worktree, asks permission, and merges into the base branch", async () => {
  const project = (await call("POST", "/api/projects", { path: repo })).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "first line" })).body;
  expect(task.branch).toStartWith("atac/first-line-");

  const permission = await until(async () => {
    const events = (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];
    return events.find((e) => e.type === "permission");
  });
  expect((await call("GET", `/api/tasks/${task.id}`)).body.status).toBe("waiting");
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "idle" ? true : undefined));

  expect(() => readFileSync(join(repo, "notes.txt"))).toThrow();
  const diff = (await call("GET", `/api/tasks/${task.id}/diff`)).body as string;
  expect(diff).toContain("+first line");

  const all = (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];
  const tail = (await call("GET", `/api/tasks/${task.id}/events?after=${all[2].seq}`)).body as any[];
  expect(tail.map((e) => e.seq)).toEqual(all.slice(3).map((e) => e.seq));

  expect((await call("POST", `/api/tasks/${task.id}/merge`)).body).toEqual({ delegated: true });
  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "merged" ? true : undefined));
  expect(readFileSync(join(repo, "notes.txt"), "utf8")).toBe("first line\n");
  expect((await git(repo, ["log", "-1", "--format=%B"])).trim()).toBe("Add notes\n\nWritten by the fake agent.");
  expect((await git(repo, ["log", "-1", "--format=%P"])).trim().split(" ")).toHaveLength(1);
  expect((await git(repo, ["log", "--format=%s"])).includes("ATAC")).toBe(false);
  const handover = ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).find((e) => e.type === "prompt" && e.label === "Merge from Review");
  expect(handover.text).toContain("merge_into_base");
  expect(((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).filter((e) => e.type === "permission")).toHaveLength(1);
  expect((await git(repo, ["branch", "--list", "atac/*"])).trim()).toBe("");
});

test("a merge can keep the task open, so one thread ships one change after another", async () => {
  const long = join(root, "long");
  await Bun.$`mkdir -p ${long}`;
  writeFileSync(join(long, "README.md"), "long\n");
  await git(long, ["init", "-q", "-b", "main"]);
  await git(long, ["add", "-A"]);
  await git(long, ["commit", "-q", "-m", "init"]);
  const project = (await call("POST", "/api/projects", { path: long })).body;
  const events = async (id: string) => (await call("GET", `/api/tasks/${id}/events`)).body as any[];
  const status = async (id: string, want: string) => until(async () => ((await call("GET", `/api/tasks/${id}`)).body.status === want ? true : undefined));
  const allowWrite = async (id: string, seen: Set<string>) => {
    const p = await until(async () => (await events(id)).find((e) => e.type === "permission" && !seen.has(e.requestId) && e.toolCall.title === "Write notes.txt"));
    seen.add(p.requestId);
    await call("POST", `/api/tasks/${id}/permission`, { requestId: p.requestId, optionId: "allow" });
  };
  const seen = new Set<string>();

  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "feature one" })).body;
  await allowWrite(task.id, seen);
  await status(task.id, "idle");
  expect((await call("POST", `/api/tasks/${task.id}/merge`, { keepOpen: true })).body).toEqual({ delegated: true });
  await until(async () => (await events(task.id)).find((e) => e.type === "notice" && e.message.startsWith("Merged into main. The task stays open")));
  await status(task.id, "idle");
  expect(readFileSync(join(long, "notes.txt"), "utf8")).toBe("feature one\n");
  expect((await call("GET", `/api/tasks/${task.id}/diff`)).body).toBe("");
  expect(existsSync(task.worktree)).toBe(true);
  expect((await git(long, ["rev-parse", task.branch])).trim()).toBe((await git(long, ["rev-parse", "main"])).trim());

  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "feature two" });
  await allowWrite(task.id, seen);
  await status(task.id, "idle");
  const diff = (await call("GET", `/api/tasks/${task.id}/diff`)).body as string;
  expect(diff).toContain("+feature two");
  expect(diff).not.toContain("+feature one");
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: 'tool merge_into_base {"message":"Add feature two"}' });
  const ask = await until(async () => (await events(task.id)).find((e) => e.type === "permission" && e.toolCall.title === "Merge into main"));
  expect(ask.options.map((o: any) => o.optionId)).toEqual(["merge", "merge_keep_open", "keep"]);
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: ask.requestId, optionId: "merge_keep_open" });
  await until(async () => (await events(task.id)).filter((e) => e.type === "notice" && e.message.startsWith("Merged into main.")).length === 2 || undefined);
  await status(task.id, "idle");
  expect((await git(long, ["log", "--format=%s", "main"])).trim().split("\n")).toEqual(["Add feature two", "Add notes", "init"]);
  expect((await events(task.id)).some((e) => e.update?.content?.text?.startsWith("Shared: The user approved and keeps the task open."))).toBe(true);

  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "feature three" });
  await allowWrite(task.id, seen);
  await status(task.id, "idle");
  await call("POST", `/api/tasks/${task.id}/merge`);
  await status(task.id, "merged");
  expect(readFileSync(join(long, "notes.txt"), "utf8")).toBe("feature one\nfeature two\nfeature three\n");
  expect((await git(long, ["branch", "--list", "atac/*"])).trim()).toBe("");
});

test("a task can start from another branch and merge into it while the project folder has a different one checked out", async () => {
  const dev = join(root, "dev");
  const remote = join(root, "dev.git");
  await Bun.$`mkdir -p ${dev}`;
  writeFileSync(join(dev, "README.md"), "dev\n");
  await git(dev, ["init", "-q", "-b", "main"]);
  await git(dev, ["add", "-A"]);
  await git(dev, ["commit", "-q", "-m", "init"]);
  await git(dev, ["checkout", "-q", "-b", "develop"]);
  writeFileSync(join(dev, "develop.txt"), "develop\n");
  await git(dev, ["add", "-A"]);
  await git(dev, ["commit", "-q", "-m", "develop work"]);
  await git(dev, ["checkout", "-q", "main"]);
  await git(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(dev, ["remote", "add", "origin", remote]);
  await git(dev, ["push", "-q", "origin", "main", "develop:release"]);
  await git(dev, ["fetch", "-q", "origin"]);
  const project = (await call("POST", "/api/projects", { path: dev })).body;
  const events = async (id: string) => (await call("GET", `/api/tasks/${id}/events`)).body as any[];
  const status = async (id: string, want: string) => until(async () => ((await call("GET", `/api/tasks/${id}`)).body.status === want ? true : undefined));

  expect((await call("GET", `/api/projects/${project.id}/branches`)).body).toEqual({
    current: "main",
    branches: [
      { name: "develop", remote: false },
      { name: "main", remote: false },
      { name: "release", remote: true },
    ],
  });
  expect((await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "x", baseRef: "nope" })).body.error).toContain("no branch called nope");

  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "on develop", baseRef: "develop" })).body;
  expect(task.baseRef).toBe("develop");
  expect(readFileSync(join(task.worktree, "develop.txt"), "utf8")).toBe("develop\n");
  const permission = await until(async () => (await events(task.id)).find((e) => e.type === "permission"));
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
  await status(task.id, "idle");

  await git(dev, ["checkout", "-q", "develop"]);
  writeFileSync(join(dev, "other.txt"), "other\n");
  await git(dev, ["add", "-A"]);
  await git(dev, ["commit", "-q", "-m", "other"]);
  await git(dev, ["checkout", "-q", "main"]);
  await call("POST", `/api/tasks/${task.id}/merge`, { keepOpen: true });
  await until(async () => (await events(task.id)).find((e) => e.type === "notice" && e.message.startsWith("Merged into develop.")));
  expect((await git(dev, ["log", "--format=%s", "develop"])).trim().split("\n")).toEqual(["Add notes", "other", "develop work", "init"]);
  expect((await git(dev, ["show", "develop:notes.txt"])).trim()).toBe("on develop");
  expect(existsSync(join(dev, "notes.txt"))).toBe(false);
  expect(await git(dev, ["status", "--porcelain"])).toBe("");
  expect((await call("GET", `/api/tasks/${task.id}/diff`)).body).toBe("");
  expect(readFileSync(join(task.worktree, "other.txt"), "utf8")).toBe("other\n");

  await git(dev, ["checkout", "-q", "develop"]);
  writeFileSync(join(dev, "notes.txt"), "theirs\n");
  await git(dev, ["add", "-A"]);
  await git(dev, ["commit", "-q", "-m", "theirs"]);
  await git(dev, ["checkout", "-q", "main"]);
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "second" });
  const again = await until(async () => (await events(task.id)).find((e) => e.type === "permission" && e.requestId !== permission.requestId));
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: again.requestId, optionId: "allow" });
  await status(task.id, "idle");
  const before = (await git(dev, ["rev-parse", "develop"])).trim();
  expect((await call("POST", `/api/tasks/${task.id}/merge`, { message: "Second" })).body.error).toContain("conflict with develop in notes.txt");
  expect((await git(dev, ["rev-parse", "develop"])).trim()).toBe(before);

  const release = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "release", baseRef: "release", start: false })).body;
  expect(release.baseRef).toBe("release");
  expect((await git(dev, ["rev-parse", "release"])).trim()).toBe((await git(dev, ["rev-parse", "origin/release"])).trim());
  for (const id of [task.id, release.id]) await call("DELETE", `/api/tasks/${id}`);
  await call("DELETE", `/api/projects/${project.id}`);
});

test("projects expose their own favicon, and only when they have one", async () => {
  const [plain] = (await call("GET", "/api/projects")).body;
  expect(plain.icon).toBeNull();

  const site = join(root, "site");
  await Bun.$`mkdir -p ${site}/public`;
  writeFileSync(join(site, "public/favicon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const project = (await call("POST", "/api/projects", { path: site, initGit: true })).body;
  expect(project.icon).toStartWith(`/api/projects/${project.id}/icon?v=`);

  const res = await fetch(base + project.icon, { headers: { cookie } });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("<svg");
  expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect((await fetch(base + `/api/projects/${plain.id}/icon`, { headers: { cookie } })).status).toBe(404);
});

test("reverting a file the task created removes it from the diff", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "second" })).body;
  const permission = await until(async () =>
    ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).find((e) => e.type === "permission"),
  );
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "idle" ? true : undefined));
  expect((await call("GET", `/api/tasks/${task.id}/diff`)).body).toContain("+second");

  await call("POST", `/api/tasks/${task.id}/revert`, { file: "notes.txt" });
  expect((await call("GET", `/api/tasks/${task.id}/diff`)).body).toBe("");
  await call("POST", `/api/tasks/${task.id}/discard`);
  expect((await call("GET", `/api/tasks/${task.id}`)).body.status).toBe("discarded");
});

test("agents report their options, and tasks run with the agent's defaults and their own choices", async () => {
  const command = `${process.execPath} ${join(import.meta.dir, "fake-agent.ts")}`;
  const added = (await call("POST", "/api/agents", { name: "Fake Two", command })).body;
  expect(added.id).toBe("fake-two");
  expect(added.options).toBeNull();

  const probed = (await call("POST", `/api/agents/${added.id}/probe`)).body;
  expect(probed.options.map((o: any) => [o.id, o.currentValue])).toEqual([
    ["model", "fast"],
    ["effort", "low"],
    ["mode", "ask"],
  ]);
  await call("POST", `/api/agents/${added.id}`, { defaults: { model: "smart", effort: "missing" } });

  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: added.id, prompt: "one", config: { effort: "high" } })).body;
  const reply = async (turn: number) => {
    const permission = await until(async () =>
      ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).filter((e) => e.type === "permission")[turn],
    );
    await call("POST", `/api/tasks/${task.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
    return until(async () => {
      const events = (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];
      const texts = events.filter((e) => e.update?.sessionUpdate === "agent_message_chunk").map((e) => e.update.content.text);
      return texts[turn];
    });
  };
  expect(await reply(0)).toBe("Wrote notes.txt (model smart, effort high); got brief + text");

  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "idle" ? true : undefined));
  expect((await call("POST", `/api/tasks/${task.id}/config`, { config: { model: "fast", effort: "high" } })).body.config.model).toBe("fast");
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "two" });
  expect(await reply(1)).toBe("Wrote notes.txt (model fast, effort high); got text");
  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "idle" ? true : undefined));
  await call("POST", `/api/tasks/${task.id}/discard`);

  expect((await call("DELETE", `/api/agents/${added.id}`)).status).toBe(200);
  expect((await call("GET", "/api/agents")).body.map((a: any) => a.id)).toEqual(["claude", "fake"]);
});

test("tasks set an agent's mode, and keep the mode the agent switches to on its own", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "which mode", config: { mode: "plan" } })).body;
  const replies = async () => ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).filter((e) => e.update?.sessionUpdate === "agent_message_chunk").map((e) => e.update.content.text);
  const reply = (turn: number) => until(async () => (await replies())[turn]);
  const idle = () => until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "idle" ? true : undefined));
  expect(await reply(0)).toBe("mode plan");
  await idle();

  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "leave plan mode" });
  expect(await reply(1)).toBe("mode code");
  await idle();
  expect((await call("GET", `/api/tasks/${task.id}`)).body.config.mode).toBe("code");

  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "which mode" });
  expect(await reply(2)).toBe("mode code");
  await idle();
  await call("POST", `/api/tasks/${task.id}/discard`);
});

test("archiving hides a task without touching its work, and deleting erases it with its worktree and branch", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "doomed" })).body;
  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "waiting" ? true : undefined));

  const archived = (await call("POST", `/api/tasks/${task.id}/archive`, { archived: true })).body;
  expect(archived.archived).toBe(true);
  expect(archived.status).toBe("waiting");
  expect((await call("POST", `/api/tasks/${task.id}/archive`, { archived: false })).body.archived).toBe(false);

  expect((await call("DELETE", `/api/tasks/${task.id}`)).status).toBe(200);
  expect((await call("GET", `/api/tasks/${task.id}`)).status).toBe(400);
  expect((await call("GET", `/api/tasks/${task.id}/events`)).body).toEqual([]);
  expect((await git(project.path, ["branch", "--list", task.branch])).trim()).toBe("");
  expect((await git(project.path, ["worktree", "list"])).trim().split("\n")).toHaveLength(1);
});

test("messages sent while the agent works wait in a queue and go out in order when the turn ends", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (
    await call("POST", "/api/tasks", {
      projectId: project.id,
      agentId: "fake",
      prompt: "first",
    })
  ).body;
  await until(async () => ((await call("GET", `/api/tasks/${task.id}`)).body.status === "waiting" ? true : undefined));

  expect((await call("POST", `/api/tasks/${task.id}/prompt`, { text: "second" })).status).toBe(200);
  expect((await call("POST", `/api/tasks/${task.id}/prompt`, { text: "dropped" })).status).toBe(200);
  expect((await call("POST", `/api/tasks/${task.id}/prompt`, { text: "third" })).status).toBe(200);
  const queued = (await call("GET", `/api/tasks/${task.id}`)).body.queued as {
    id: string;
    text: string;
  }[];
  expect(queued.map((q) => q.text)).toEqual(["second", "dropped", "third"]);
  const prompts = async () => ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).filter((e) => e.type === "prompt").map((e) => e.text);
  expect(await prompts()).toEqual(["first"]);

  expect((await call("POST", `/api/tasks/${task.id}/unqueue`, { id: queued[1]!.id })).body.queued.map((q: any) => q.text)).toEqual(["second", "third"]);
  expect((await call("POST", `/api/tasks/${task.id}/unqueue`, { id: queued[1]!.id })).status).toBe(400);

  for (let turn = 0; turn < 3; turn++) {
    const permission = await until(
      async () => ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).filter((e) => e.type === "permission")[turn],
    );
    await call("POST", `/api/tasks/${task.id}/permission`, {
      requestId: permission.requestId,
      optionId: "allow",
    });
  }
  await until(async () => {
    const t = (await call("GET", `/api/tasks/${task.id}`)).body;
    return t.status === "idle" && t.queued.length === 0 ? true : undefined;
  });
  expect(await prompts()).toEqual(["first", "second", "third"]);
  await call("POST", `/api/tasks/${task.id}/discard`);
});

test("send now stops the turn and sends that queued message ahead of the others", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "first" })).body;
  const status = async () => (await call("GET", `/api/tasks/${task.id}`)).body;
  await until(async () => ((await status()).status === "waiting" ? true : undefined));
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "later" });
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "urgent" });
  const urgent = (await status()).queued.find((q: any) => q.text === "urgent");

  expect((await call("POST", `/api/tasks/${task.id}/sendNow`, { id: urgent.id })).status).toBe(200);
  const prompts = async () => ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).filter((e) => e.type === "prompt").map((e) => e.text);
  await until(async () => ((await prompts()).length === 2 ? true : undefined));
  expect(await prompts()).toEqual(["first", "urgent"]);
  expect((await status()).queued.map((q: any) => q.text)).toEqual(["later"]);
  expect((await call("POST", `/api/tasks/${task.id}/sendNow`, { id: urgent.id })).status).toBe(400);
  await call("POST", `/api/tasks/${task.id}/discard`);
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const upload = async (taskId: string, name: string, body: Buffer | string, type: string) => {
  const res = await fetch(`${base}/api/tasks/${taskId}/uploads`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": type, "x-file-name": encodeURIComponent(name) },
    body: typeof body === "string" ? body : new Blob([new Uint8Array(body)]),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { path: string; relPath: string; name: string; size: number; type: string };
};
const finishTurn = async (taskId: string, turn: number) => {
  const permission = await until(async () => ((await call("GET", `/api/tasks/${taskId}/events`)).body as any[]).filter((e) => e.type === "permission")[turn]);
  await call("POST", `/api/tasks/${taskId}/permission`, { requestId: permission.requestId, optionId: "allow" });
  await until(async () => ((await call("GET", `/api/tasks/${taskId}`)).body.status === "idle" ? true : undefined));
  const events = (await call("GET", `/api/tasks/${taskId}/events`)).body as any[];
  return events.filter((e) => e.update?.sessionUpdate === "agent_message_chunk")[turn].update.content.text as string;
};

test("a task created without starting takes uploads, and its first prompt carries them to the agent", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "Look at these\nplease", start: false })).body;
  expect(task.title).toBe("Look at these");
  expect(task.status).toBe("idle");
  expect((await call("GET", `/api/tasks/${task.id}/events`)).body).toEqual([]);

  const image = await upload(task.id, "shot.png", png, "image/png");
  const notes = await upload(task.id, "notes.txt", "some log\n", "text/plain");
  expect((await call("POST", `/api/tasks/${task.id}/prompt`, { text: "Look at these\nplease", attachments: [image.relPath, notes.relPath] })).status).toBe(200);

  const reply = await finishTurn(task.id, 0);
  const url = (p: string) => Bun.pathToFileURL(p).href;
  expect(reply).toBe(
    `Wrote notes.txt (model fast, effort low); got brief + text + image(image/png, ${png.length} bytes) + resource_link(shot.png @ ${url(image.path)}) + resource_link(notes.txt @ ${url(notes.path)})`,
  );
  const written = (await call("GET", `/api/tasks/${task.id}/diff`)).body as string;
  expect(written).toContain(`+- ${image.path}`);
  expect(written).not.toContain(".atac/uploads/.gitignore");

  const prompt = ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).find((e) => e.type === "prompt");
  expect(prompt.text).toBe("Look at these\nplease");
  expect(prompt.attachments).toEqual([
    { name: "shot.png", relPath: image.relPath, type: "image/png", size: png.length },
    { name: "notes.txt", relPath: notes.relPath, type: "text/plain", size: 9 },
  ]);

  await call("POST", `/api/tasks/${task.id}/prompt`, { attachments: [notes.relPath] });
  expect(await finishTurn(task.id, 1)).toBe(`Wrote notes.txt (model fast, effort low); got text + resource_link(notes.txt @ ${url(notes.path)})`);

  const file = (relPath: string) => relPath.split("/").pop()!;
  const img = await fetch(`${base}/api/tasks/${task.id}/uploads/${file(image.relPath)}`, { headers: { cookie } });
  expect(img.status).toBe(200);
  expect(img.headers.get("content-type")).toBe("image/png");
  expect(img.headers.get("x-content-type-options")).toBe("nosniff");
  expect(img.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(Buffer.from(await img.arrayBuffer()).equals(png)).toBe(true);
  const txt = await fetch(`${base}/api/tasks/${task.id}/uploads/${file(notes.relPath)}`, { headers: { cookie } });
  expect(txt.headers.get("content-disposition")).toStartWith("attachment");
  expect(txt.headers.get("content-type")).toBe("application/octet-stream");
  expect(await txt.text()).toBe("some log\n");
  await call("POST", `/api/tasks/${task.id}/discard`);
});

test("prompts refuse attachments that are not this task's uploads, and read-back refuses traversal", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "guarded", start: false })).body;
  const other = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "other", start: false })).body;
  const mine = await upload(task.id, "a.txt", "a", "text/plain");
  const theirs = await upload(other.id, "b.txt", "b", "text/plain");
  const worktree = mine.path.slice(0, -mine.relPath.length - 1);

  for (const bad of [
    `.atac/uploads/../../README.md`,
    `${mine.relPath}/../${mine.relPath.split("/").pop()}`,
    mine.path,
    "README.md",
    ".atac/uploads/.gitignore",
    ".atac/uploads/20250101000000-abcdef-missing.txt",
    theirs.relPath,
    `../${other.id}/${theirs.relPath}`,
  ]) {
    const res = await call("POST", `/api/tasks/${task.id}/prompt`, { text: "x", attachments: [bad] });
    expect(res.status, bad).toBe(400);
  }
  expect((await call("POST", `/api/tasks/${task.id}/prompt`, { text: "x", attachments: "nope" })).status).toBe(400);
  expect((await call("POST", `/api/tasks/${task.id}/prompt`, {})).status).toBe(400);
  expect((await call("GET", `/api/tasks/${task.id}/events`)).body).toEqual([]);

  const link = `${mine.relPath.split("/").pop()!.slice(0, 22)}link.txt`;
  await Bun.$`ln -s ${join(worktree, "README.md")} ${join(worktree, ".atac/uploads", link)}`;
  expect((await call("POST", `/api/tasks/${task.id}/prompt`, { text: "x", attachments: [`.atac/uploads/${link}`] })).status).toBe(400);

  for (const bad of ["..%2F..%2FREADME.md", "%2e%2e%2f%2e%2e%2fREADME.md", ".gitignore", link, "..", encodeURIComponent(mine.path)]) {
    const res = await fetch(`${base}/api/tasks/${task.id}/uploads/${bad}`, { headers: { cookie } });
    expect(res.status, bad).toBe(404);
    expect(await res.text()).not.toContain("hello");
  }
  expect((await fetch(`${base}/api/tasks/${task.id}/uploads/${theirs.relPath.split("/").pop()}`, { headers: { cookie } })).status).toBe(404);
  await call("DELETE", `/api/tasks/${task.id}`);
  await call("DELETE", `/api/tasks/${other.id}`);
});

test("agents share worktree files into the chat through ATAC's MCP server, and only their own task's", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "share", start: false })).body;
  const worktree = (await upload(task.id, "seed.txt", "x", "text/plain")).path.replace(/\/\.atac\/uploads\/[^/]+$/, "");
  await Bun.$`mkdir -p ${join(worktree, "shots")}`;
  writeFileSync(join(worktree, "shots/home.png"), png);
  writeFileSync(join(worktree, "logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);

  const turn = async (text: string) => {
    const before = ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).length;
    await call("POST", `/api/tasks/${task.id}/prompt`, { text });
    return until(async () => {
      const events = (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];
      return events.slice(before).some((e) => e.type === "stop") ? events.slice(before) : undefined;
    });
  };

  const shared = await turn("share shots/home.png");
  const media = shared.find((e) => e.type === "media");
  expect(media).toMatchObject({ source: "file", caption: "Here it is", attachments: [{ name: "home.png", type: "image/png", size: png.length }] });
  const copy = await fetch(`${base}/api/tasks/${task.id}/uploads/${media.attachments[0].relPath.split("/").pop()}`, { headers: { cookie } });
  expect(Buffer.from(await copy.arrayBuffer()).equals(png)).toBe(true);
  const chunks = shared.filter((e) => e.update?.sessionUpdate === "agent_message_chunk").map((e) => e.update.content);
  expect(chunks[0].text).toBe("Shared: Shared shots/home.png with the user in the chat.");
  expect(chunks[1]).toMatchObject({ type: "image", mimeType: "image/png" });

  const refused = await turn("share ../../README.md");
  expect(refused.find((e) => e.update?.sessionUpdate === "agent_message_chunk").update.content.text).toBe("Failed: Paths must stay inside the task's worktree");
  expect(refused.some((e) => e.type === "media")).toBe(false);

  for (const headers of [{}, { authorization: "Bearer nope" }, { cookie }] as Record<string, string>[]) {
    const res = await fetch(`${base}/agent-tools/share`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ path: "logo.svg" }) });
    expect(res.status).toBe(401);
  }

  const raw = (path: string) => fetch(`${base}/api/tasks/${task.id}/files/raw?path=${encodeURIComponent(path)}`, { headers: { cookie } });
  for (const path of ["shots/home.png", join(worktree, "shots/home.png")]) {
    const res = await raw(path);
    expect(res.headers.get("content-type"), path).toBe("image/png");
    expect(res.headers.get("content-disposition"), path).toStartWith("inline");
  }
  const svg = await raw("logo.svg");
  expect(svg.headers.get("content-type")).toBe("application/octet-stream");
  expect(svg.headers.get("content-disposition")).toStartWith("attachment");
  for (const bad of ["../../README.md", join(root, "repo/README.md"), ".git/config", "shots"]) expect((await raw(bad)).status, bad).toBe(400);
  expect((await fetch(`${base}/api/tasks/${task.id}/files/raw?path=shots/home.png`)).status).toBe(401);
  await call("DELETE", `/api/tasks/${task.id}`);
});

test("agents ask for preview secrets in a form, and the values stay out of the chat, the agent, and the worktree", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "secrets", start: false })).body;
  const events = async () => (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];
  const ask = async (args: unknown) => {
    const before = (await events()).length;
    await call("POST", `/api/tasks/${task.id}/prompt`, { text: `tool request_secrets ${JSON.stringify(args)}` });
    return until(async () => (await events()).slice(before).find((e) => e.type === "secrets_request"));
  };
  const reply = async (requestId: string) =>
    until(async () => {
      const all = await events();
      const at = all.findIndex((e) => e.type === "secrets_resolved" && e.requestId === requestId);
      return at >= 0 ? all.slice(at).find((e) => e.update?.sessionUpdate === "agent_message_chunk")?.update.content.text : undefined;
    });

  const first = await ask({ reason: "Composer needs the license keys", secrets: [{ name: "GF_LICENSE_KEY", description: "From gravityforms.com" }, "ACF_LICENSE_KEY"] });
  expect(first).toMatchObject({ reason: "Composer needs the license keys", secrets: [{ name: "GF_LICENSE_KEY", description: "From gravityforms.com", saved: false }, { name: "ACF_LICENSE_KEY", saved: false }] });
  expect((await call("GET", `/api/tasks/${task.id}`)).body.status).toBe("waiting");
  expect((await call("POST", `/api/tasks/${task.id}/permission`, { requestId: first.requestId, optionId: "allow" })).status).toBe(400);
  const stray = await call("POST", `/api/tasks/${task.id}/secrets`, { requestId: first.requestId, values: { OTHER: "x" } });
  expect(stray.body.error).toBe("The agent didn't ask for OTHER");

  await call("POST", `/api/tasks/${task.id}/secrets`, { requestId: first.requestId, values: { GF_LICENSE_KEY: "gf-secret-123", ACF_LICENSE_KEY: "" } });
  const text = await reply(first.requestId);
  expect(text).toStartWith("Shared: The user saved GF_LICENSE_KEY. They left ACF_LICENSE_KEY empty");
  expect((await call("GET", `/api/projects/${project.id}/secrets`)).body.map((x: any) => x.name)).toEqual(["GF_LICENSE_KEY"]);

  const second = await ask({ secrets: [{ name: "GF_LICENSE_KEY" }] });
  expect(second.secrets).toEqual([{ name: "GF_LICENSE_KEY", saved: true }]);
  await call("POST", `/api/tasks/${task.id}/secrets`, { requestId: second.requestId, values: {} });
  expect(await reply(second.requestId)).toContain("GF_LICENSE_KEY kept the value already saved.");

  const declined = await ask({ secrets: ["EISMA_API_KEY"] });
  await call("POST", `/api/tasks/${task.id}/secrets`, { requestId: declined.requestId, values: null });
  expect(await reply(declined.requestId)).toStartWith("Shared: The user declined");
  expect((await events()).find((e) => e.type === "secrets_resolved" && e.requestId === declined.requestId).provided).toBeNull();

  for (const [name, error] of [
    ["ATAC_PREVIEW_URL", "ATAC_PREVIEW_URL is reserved"],
    ["has-dash", "has-dash isn't a valid environment variable name"],
  ]) {
    const before = (await events()).length;
    await call("POST", `/api/tasks/${task.id}/prompt`, { text: `tool request_secrets ${JSON.stringify({ secrets: [name] })}` });
    const answer = await until(async () => (await events()).slice(before).find((e) => e.update?.sessionUpdate === "agent_message_chunk")?.update.content.text);
    expect(answer).toBe(`Failed: ${error}`);
  }
  expect((await call("POST", `/api/projects/${project.id}/secrets/PATH`, { value: "x" })).status).toBe(400);
  expect((await call("POST", `/api/projects/${project.id}/secrets/STRIPE_KEY`, { value: "" })).status).toBe(400);
  expect((await call("POST", `/api/projects/${project.id}/secrets/STRIPE_KEY`, { value: "sk_test" })).body.map((x: any) => x.name)).toEqual(["GF_LICENSE_KEY", "STRIPE_KEY"]);
  expect((await call("DELETE", `/api/projects/${project.id}/secrets/STRIPE_KEY`)).body.map((x: any) => x.name)).toEqual(["GF_LICENSE_KEY"]);

  const log = JSON.stringify(await events());
  expect(log).not.toContain("gf-secret-123");
  expect(log).not.toContain("sk_test");
  expect(JSON.stringify((await call("GET", `/api/projects/${project.id}/secrets`)).body)).not.toContain("gf-secret-123");
  await call("DELETE", `/api/projects/${project.id}/secrets/GF_LICENSE_KEY`);
  await call("DELETE", `/api/tasks/${task.id}`);
});

test("dictation keeps keys on the server and sends clips to the chosen provider", async () => {
  const seen: { auth: string | null; model: unknown; language: unknown; prompt: unknown; bytes: number }[] = [];
  const fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const form = await req.formData();
      const file = form.get("file") as File;
      seen.push({ auth: req.headers.get("authorization"), model: form.get("model"), language: form.get("language"), prompt: form.get("prompt"), bytes: file.size });
      return Response.json({ text: " [BLANK_AUDIO] Fix the login (page)  " });
    },
  });
  try {
    const state = (await call("GET", "/api/dictation")).body;
    expect(state.engine).toBe("auto");
    expect(state.models.map((m: any) => m.id)).toEqual(["base", "small", "large-v3-turbo"]);

    for (const bad of [{ engine: "nope" }, { language: "../x" }, { model: "tiny.en" }, { custom: { url: "ftp://x" } }])
      expect((await call("POST", "/api/dictation", bad)).status, JSON.stringify(bad)).toBe(400);

    const wav = new Uint8Array(1234);
    const transcribe = (body: Uint8Array<ArrayBuffer>) =>
      fetch(`${base}/api/dictation/transcribe?hint=atac`, { method: "POST", headers: { cookie, origin: base, "content-type": "audio/wav" }, body });

    const set = (await call("POST", "/api/dictation", { engine: "custom", language: "nl", custom: { url: `http://127.0.0.1:${fake.port}/v1/`, model: "whisper-x" }, keys: { custom: "sk-secret" } })).body;
    expect(set.active).toBe("custom");
    expect(set.keys.custom).toBe("saved");
    expect(JSON.stringify(set)).not.toContain("sk-secret");
    expect(set.custom.url).toBe(`http://127.0.0.1:${fake.port}/v1`);

    const res = await transcribe(wav);
    expect(await res.json()).toEqual({ text: "Fix the login (page)", provider: "custom" });
    expect(seen[0]).toEqual({ auth: "Bearer sk-secret", model: "whisper-x", language: "nl", prompt: "atac", bytes: 1234 });
    expect((await transcribe(new Uint8Array())).status).toBe(400);
    expect((await fetch(`${base}/api/dictation/transcribe`, { method: "POST", headers: { cookie, origin: "https://evil.example" }, body: wav })).status).toBe(403);

    await call("POST", "/api/dictation", { custom: { url: "" }, keys: { custom: "" } });
    const off = await transcribe(wav);
    expect(off.status).toBe(400);
    expect((await off.json()).error).toContain("Settings");
  } finally {
    fake.stop(true);
    await call("POST", "/api/dictation", { engine: "auto", language: "auto" });
  }
});

test("the profile keeps a name and a small image avatar, and refuses anything else", async () => {
  expect((await call("GET", "/api/profile")).body).toEqual({ name: "", avatar: null });
  const avatar = `data:image/png;base64,${png.toString("base64")}`;
  expect((await call("POST", "/api/profile", { name: "  Jeffrey  ", avatar })).body).toEqual({ name: "Jeffrey", avatar });
  for (const bad of [{ avatar: "data:image/svg+xml;base64,PHN2Zz4=" }, { avatar: "https://example.com/me.png" }, { name: 3 }])
    expect((await call("POST", "/api/profile", bad)).status, JSON.stringify(bad)).toBe(400);
  expect((await call("POST", "/api/profile", { avatar: null })).body).toEqual({ name: "Jeffrey", avatar: null });
});

test("assistants with a token start and follow threads over MCP, and read-only tokens can only look", async () => {
  const mcp = async (secret: string, method: string, params?: object) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { status: res.status, body: res.status === 200 ? ((await res.json()) as any) : null };
  };
  const tool = async (secret: string, name: string, args: object = {}) => (await mcp(secret, "tools/call", { name, arguments: args })).body.result;

  expect((await mcp("atac_wrong", "initialize")).status).toBe(401);
  const { secret: writer } = (await call("POST", "/api/mcp-tokens", { name: "Grok", access: "write" })).body;
  const { secret: reader, token: readerToken } = (await call("POST", "/api/mcp-tokens", { name: "Viewer", access: "read" })).body;
  expect((await call("GET", "/api/mcp-tokens")).body.map((t: any) => [t.name, t.access])).toEqual([
    ["Grok", "write"],
    ["Viewer", "read"],
  ]);
  expect(JSON.stringify((await call("GET", "/api/mcp-tokens")).body)).not.toContain(writer);

  expect((await mcp(writer, "initialize", { protocolVersion: "2025-06-18" })).body.result.serverInfo.name).toBe("atac");
  const names = async (secret: string) => (await mcp(secret, "tools/list")).body.result.tools.map((t: any) => t.name);
  expect(await names(writer)).toContain("start_thread");
  expect(await names(reader)).not.toContain("start_thread");
  expect(await names(reader)).not.toContain("send_message");

  const [project] = (await call("GET", "/api/projects")).body;
  const refused = await tool(reader, "start_thread", { project: project.name, prompt: "nope" });
  expect(refused.isError).toBe(true);
  expect((await call("GET", "/api/tasks")).body.some((t: any) => t.title === "nope")).toBe(false);

  const started = (await tool(writer, "start_thread", { project: project.name.toUpperCase(), agent: "Fake", prompt: "over mcp", config: { model: "smart" } })).structuredContent;
  expect(started.status).toBe("running");
  expect(started.url).toBe(`${base}/t/${started.id}`);

  const asking = (await tool(reader, "wait_for_thread", { thread: started.id, timeout_seconds: 10 })).structuredContent;
  expect(asking.status).toBe("waiting");
  expect(asking.needs_user).toContain("Write notes.txt");

  const permission = ((await call("GET", `/api/tasks/${started.id}/events`)).body as any[]).find((e) => e.type === "permission");
  await call("POST", `/api/tasks/${started.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
  const done = (await tool(reader, "wait_for_thread", { thread: started.id, timeout_seconds: 10 })).structuredContent;
  expect(done.status).toBe("idle");
  expect(done.latest_reply).toStartWith("Wrote notes.txt (model smart");
  expect(done.changed_files).toEqual([{ file: "notes.txt", added: 1, removed: 0 }]);

  expect((await tool(writer, "send_message", { thread: started.id, text: "again" })).structuredContent.status).toBe("running");
  expect((await tool(reader, "get_thread", { thread: started.id })).structuredContent.latest_reply).toBeNull();
  const listed = async (args: object) => (await tool(reader, "list_threads", { project: project.id, ...args })).structuredContent.threads.map((t: any) => t.id);
  expect((await listed({}))[0]).toBe(started.id);
  expect(await listed({ status: "merged" })).not.toContain(started.id);

  await call("DELETE", `/api/mcp-tokens/${readerToken.id}`);
  expect((await mcp(reader, "tools/list")).status).toBe(401);
  await call("POST", `/api/tasks/${started.id}/discard`);
});

test("subscribed devices get a push when a thread needs the user and when it finishes, and dead subscriptions are dropped", async () => {
  const sent: { endpoint: string; message: any }[] = [];
  app.push.send = async (sub, payload) => {
    if (sub.endpoint.endsWith("/gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    sent.push({ endpoint: sub.endpoint, message: JSON.parse(payload) });
    return undefined as any;
  };
  expect((await call("GET", "/api/push")).body.publicKey).toMatch(/^[\w-]{80,}$/);
  const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
  expect((await call("POST", "/api/push", { endpoint: "http://insecure.example/x", keys })).status).toBe(400);
  await call("POST", "/api/push", { endpoint: "https://push.example/phone", keys });
  await call("POST", "/api/push", { endpoint: "https://push.example/gone", keys });

  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "notify me" })).body;
  const asking = await until(async () => sent.find((s) => s.message.tag === task.id));
  expect(asking.endpoint).toBe("https://push.example/phone");
  expect(asking.message).toEqual({ title: "notify me needs you", body: "Asks permission: Write notes.txt", url: `/t/${task.id}`, tag: task.id });

  const permission = ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).find((e) => e.type === "permission");
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
  const done = await until(async () => sent.filter((s) => s.message.tag === task.id)[1]);
  expect(done.message.title).toBe("notify me");
  expect(done.message.body).toStartWith("Wrote notes.txt");

  sent.length = 0;
  await call("POST", "/api/push/test");
  expect(sent.map((s) => s.endpoint)).toEqual(["https://push.example/phone"]);
  await call("POST", "/api/push/unsubscribe", { endpoint: "https://push.example/phone" });
  sent.length = 0;
  await call("POST", "/api/push/test");
  expect(sent).toEqual([]);
  await call("POST", `/api/tasks/${task.id}/discard`);
});

test("threads push no notification while someone is using ATAC on any device", async () => {
  const sent: string[] = [];
  app.push.send = async (_sub, payload) => (sent.push(JSON.parse(payload).tag), undefined as any);
  const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
  await call("POST", "/api/push", { endpoint: "https://push.example/phone", keys });
  const ws = new WebSocket(`ws://127.0.0.1:${app.server.port}/ws`, { headers: { cookie, origin: base } } as any);
  await new Promise((resolve) => (ws.onopen = resolve));
  ws.send(JSON.stringify({ type: "presence", active: true }));
  await Bun.sleep(50);

  const [project] = (await call("GET", "/api/projects")).body;
  const watched = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "watched" })).body;
  await until(async () => ((await call("GET", `/api/tasks/${watched.id}`)).body.status === "waiting" ? true : undefined));
  await Bun.sleep(100);
  expect(sent).not.toContain(watched.id);

  ws.send(JSON.stringify({ type: "presence", active: false }));
  await Bun.sleep(50);
  const away = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "away" })).body;
  await until(async () => (sent.includes(away.id) ? true : undefined));
  ws.close();
  await call("POST", "/api/push/unsubscribe", { endpoint: "https://push.example/phone" });
  for (const t of [watched, away]) await call("POST", `/api/tasks/${t.id}/discard`);
});

test("GitHub device sign-in stores the token, fills in the commit identity, and the setup checklist follows", async () => {
  const gh = app.github;
  gh.ghToken = async () => null;
  const tokens: string[] = [];
  let approved = false;
  let issued = "gho_secret";
  gh.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/login/device/code")) {
      expect(body.client_id).toBe("Iv1.testclient123");
      return Response.json({ device_code: "dev", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 0 });
    }
    if (url.endsWith("/login/oauth/access_token")) return Response.json(approved ? { access_token: issued } : { error: "authorization_pending" });
    if (url.includes("/user/orgs")) {
      const token = new Headers(init?.headers).get("authorization");
      return Response.json(token === "Bearer gho_more" ? [{ login: "zeta" }, { login: "acme" }] : [{ login: "acme" }]);
    }
    if (url.endsWith("/user")) {
      tokens.push(new Headers(init?.headers).get("authorization")!);
      return Response.json({ login: "octo", id: 42, name: "Octo Cat" });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;

  const checks = async () => Object.fromEntries(((await call("GET", "/api/setup")).body as any[]).map((c) => [c.id, c.ok]));
  expect((await checks()).github).toBe(false);
  expect((await call("GET", "/api/github")).body.clientId).toBe("built-in");
  expect((await call("POST", "/api/github/client-id", { clientId: "not valid!" })).status).toBe(400);
  expect((await call("POST", "/api/github/client-id", { clientId: "Iv1.testclient123" })).body.clientId).toBe("saved");

  const started = (await call("POST", "/api/github/device")).body;
  expect(started.device.userCode).toBe("ABCD-1234");
  expect(started.connected).toBe(false);
  approved = true;
  const state = await until(async () => {
    const s = (await call("GET", "/api/github")).body;
    return s.connected ? s : undefined;
  });
  expect(state).toMatchObject({ connected: true, source: "atac", login: "octo", device: null });
  expect(tokens).toContain("Bearer gho_secret");
  expect(JSON.stringify(state)).not.toContain("gho_secret");
  expect((await call("GET", "/api/git-identity")).body).toEqual({ name: "Octo Cat", email: "42+octo@users.noreply.github.com", source: "github" });
  expect(await checks()).toEqual({ agent: true, github: true, docker: expect.any(Boolean), https: expect.any(Boolean) });

  expect((await call("POST", "/api/git-identity", { name: "Me", email: "nope" })).status).toBe(400);
  expect((await call("POST", "/api/git-identity", { name: "Me", email: "me@example.com" })).body).toEqual({ name: "Me", email: "me@example.com", source: "saved" });
  expect((await call("POST", "/api/git-identity", { name: "", email: "" })).body.source).toBe("github");

  expect(state.orgs).toEqual(["acme"]);
  expect(state.oauthAppAccessUrl).toBe("https://github.com/settings/connections/applications/Iv1.testclient123");
  approved = false;
  issued = "gho_more";
  const again = (await call("POST", "/api/github/device")).body;
  expect(again).toMatchObject({ connected: true, login: "octo", device: { userCode: "ABCD-1234" } });
  approved = true;
  const reconnected = await until(async () => {
    const s = (await call("GET", "/api/github")).body;
    return s.device === null && s.orgs?.length === 2 ? s : undefined;
  }, 15_000);
  expect(reconnected).toMatchObject({ connected: true, source: "atac", orgs: ["acme", "zeta"] });
  expect(await app.github.token()).toBe("gho_more");

  const after = (await call("POST", "/api/github/disconnect")).body;
  expect(after).toMatchObject({ connected: false, clientId: "saved" });
});

test("projects come from a browsed folder, a clone, or a new repository, and land in the projects folder", async () => {
  const home = join(root, "code");
  expect((await call("POST", "/api/projects/root", { path: home })).body.path).toBe(home);

  const remote = join(root, "remote.git");
  await git(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(repo, ["push", "-q", remote, "HEAD:main"]);

  const cloned = (await call("POST", "/api/projects/clone", { url: `file://${remote}` })).body;
  expect(cloned).toMatchObject({ name: "remote", path: join(home, "remote") });
  expect(readFileSync(join(home, "remote", "README.md"), "utf8")).toBe("hello\n");
  expect((await call("POST", "/api/projects/clone", { url: `file://${remote}` })).body.error).toContain("already exists");
  expect((await call("POST", "/api/projects/clone", { url: "--upload-pack=touch /tmp/x" })).status).toBe(400);
  expect((await call("POST", "/api/projects/clone", { url: "ext::sh -c touch% /tmp/x" })).status).toBe(400);
  expect((await call("POST", "/api/projects/clone", { url: `file://${root}/missing.git` })).status).toBe(400);
  expect(existsSync(join(home, "missing"))).toBe(false);

  const fresh = (await call("POST", "/api/projects/new", { name: "fresh-app" })).body;
  expect(fresh.path).toBe(join(home, "fresh-app"));
  expect((await git(fresh.path, ["log", "--format=%s"])).trim()).toBe("Initial commit");
  expect((await call("POST", "/api/projects/new", { name: "../escape" })).status).toBe(400);

  const published = join(root, "published.git");
  await git(root, ["init", "-q", "--bare", "-b", "main", published]);
  const gh = app.github as any;
  gh.ghToken = async () => "gho_cli";
  gh.ghLogin = null;
  const created: any[] = [];
  gh.fetch = async (input: string, init?: RequestInit) => {
    if (input.endsWith("/user/repos") && init?.method === "POST") {
      created.push(JSON.parse(String(init.body)));
      return Response.json({ clone_url: `file://${published}` }, { status: 201 });
    }
    return Response.json({ login: "octo", id: 1, name: null });
  };
  const shipped = (await call("POST", "/api/projects/new", { name: "shipped", github: "private" })).body;
  expect(created).toEqual([{ name: "shipped", private: true, auto_init: false }]);
  expect((await git(published, ["log", "--format=%s", "main"])).trim()).toBe("Initial commit");
  expect((await git(published, ["log", "--format=%an <%ae>", "main"])).trim()).toBe("octo <1+octo@users.noreply.github.com>");
  expect((await git(shipped.path, ["remote", "get-url", "origin"])).trim()).toBe(`file://${published}`);

  const listing = (await call("GET", "/api/projects/browse")).body;
  expect(listing.path).toBe(home);
  expect(listing.entries.map((e: any) => [e.name, e.repo])).toEqual([
    ["fresh-app", true],
    ["remote", true],
    ["shipped", true],
  ]);
  expect((await call("GET", `/api/projects/browse?path=${encodeURIComponent(listing.parent)}`)).body.entries.some((e: any) => e.name === "code")).toBe(true);
});

test("tasks push, open a pull request, and merge with errors that name the problem, and an agent's merge waits for the user", async () => {
  const pub = join(root, "pub");
  const remote = join(root, "pub.git");
  await Bun.$`mkdir -p ${pub}`;
  writeFileSync(join(pub, "README.md"), "pub\n");
  await git(pub, ["init", "-q", "-b", "main"]);
  await git(pub, ["add", "-A"]);
  await git(pub, ["commit", "-q", "-m", "init"]);
  await git(root, ["init", "-q", "--bare", "-b", "main", remote]);
  await git(pub, ["remote", "add", "origin", "https://github.com/octo/pub.git"]);
  await git(pub, ["config", `url.file://${remote}.pushInsteadOf`, "https://github.com/octo/pub.git"]);
  await git(pub, ["push", "-q", "origin", "main"]);
  const project = (await call("POST", "/api/projects", { path: pub })).body;

  const gh = app.github as any;
  gh.ghToken = async () => "gho_test";
  gh.ghLogin = null;
  // Fetches from origin go to the local bare repo too; insteadOf in the repo's config would also rewrite the origin URL ATAC reads.
  const authArgs = gh.gitAuthArgs.bind(gh);
  gh.gitAuthArgs = async (url: string) => [...(await authArgs(url)), "-c", `url.file://${remote}.insteadOf=https://github.com/octo/pub.git`];
  const pulls: any[] = [];
  gh.fetch = async (input: string, init?: RequestInit) => {
    if (input.includes("/repos/octo/pub/pulls?")) return Response.json(pulls.map(() => ({ html_url: "https://github.com/octo/pub/pull/7", number: 7 })));
    if (input.endsWith("/repos/octo/pub/pulls") && init?.method === "POST") {
      pulls.push(JSON.parse(String(init.body)));
      return Response.json({ html_url: "https://github.com/octo/pub/pull/7", number: 7 }, { status: 201 });
    }
    return Response.json({ login: "octo", id: 1, name: null });
  };

  const events = async (id: string) => (await call("GET", `/api/tasks/${id}/events`)).body as any[];
  const status = async (id: string, want: string) => until(async () => ((await call("GET", `/api/tasks/${id}`)).body.status === want ? true : undefined));
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "pub change" })).body;
  const permission = await until(async () => (await events(task.id)).find((e) => e.type === "permission"));
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: permission.requestId, optionId: "allow" });
  await status(task.id, "idle");

  expect((await call("POST", `/api/tasks/${task.id}/pullRequest`)).body).toEqual({ delegated: true });
  await until(async () => (pulls.length ? true : undefined));
  await status(task.id, "idle");
  expect(pulls).toEqual([{ head: task.branch, base: "main", title: "Add notes", body: "Written by the fake agent." }]);
  expect((await git(remote, ["show", `${task.branch}:notes.txt`])).trim()).toBe("pub change");
  expect((await git(remote, ["log", "--format=%B", `main..${task.branch}`])).trim()).toBe("Add notes\n\nWritten by the fake agent.");
  expect((await call("POST", `/api/tasks/${task.id}/pullRequest`, { title: "Add notes" })).body.number).toBe(7);
  expect(pulls).toHaveLength(1);
  expect((await call("POST", `/api/tasks/${task.id}/push`, { message: "Add pub notes" })).body).toEqual({ branch: task.branch });
  expect((await git(remote, ["log", "--format=%s", `main..${task.branch}`])).trim()).toBe("Add pub notes");
  expect((await git(pub, ["log", "--format=%s", `main..${task.branch}`])).trim()).toBe("ATAC: turn 1");
  expect((await events(task.id)).some((e) => e.type === "notice" && e.message === "Pull request #7: https://github.com/octo/pub/pull/7")).toBe(true);

  writeFileSync(join(pub, "README.md"), "edited\n");
  expect((await call("POST", `/api/tasks/${task.id}/merge`)).body.error).toContain("uncommitted changes in README.md");
  await git(pub, ["checkout", "-q", "--", "README.md"]);
  await git(pub, ["checkout", "-q", "-b", "elsewhere"]);
  const side = join(root, "pub-side");
  await git(pub, ["worktree", "add", "-q", side, "main"]);
  expect((await call("POST", `/api/tasks/${task.id}/merge`)).body.error).toContain(`main is checked out in ${side}. Check out another branch there`);
  await git(pub, ["worktree", "remove", "--force", side]);
  await git(pub, ["checkout", "-q", "main"]);
  writeFileSync(join(pub, "notes.txt"), "theirs\n");
  await git(pub, ["add", "notes.txt"]);
  await git(pub, ["commit", "-q", "-m", "theirs"]);
  expect((await call("POST", `/api/tasks/${task.id}/merge`, { message: "Add notes" })).body.error).toContain("conflict with main in notes.txt");
  expect(existsSync(join(pub, ".git", "MERGE_HEAD"))).toBe(false);
  expect((await git(pub, ["status", "--porcelain"])).trim()).toBe("");
  await git(pub, ["reset", "-q", "--hard", "HEAD~1"]);

  // Someone else pushed to origin's main. If the project folder has its own commits too, merging is refused up front,
  // so the task stays open instead of merging and then failing to push.
  const other = join(root, "pub-other");
  await git(root, ["clone", "-q", remote, other]);
  writeFileSync(join(other, "upstream.txt"), "upstream\n");
  await git(other, ["add", "-A"]);
  await git(other, ["commit", "-q", "-m", "upstream"]);
  await git(other, ["push", "-q", "origin", "main"]);
  writeFileSync(join(pub, "local.txt"), "local\n");
  await git(pub, ["add", "-A"]);
  await git(pub, ["commit", "-q", "-m", "local"]);
  expect((await call("POST", `/api/tasks/${task.id}/merge`, { push: true, message: "Add notes" })).body.error).toContain("both have commits the other doesn't");
  expect((await call("GET", `/api/tasks/${task.id}`)).body.status).toBe("idle");
  await git(pub, ["reset", "-q", "--hard", "HEAD~1"]);

  await call("POST", `/api/tasks/${task.id}/prompt`, { text: 'tool merge_into_base {"push":true}' });
  await until(async () => (await events(task.id)).find((e) => e.update?.content?.text?.startsWith("Failed: message is required")));
  await status(task.id, "idle");
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: 'tool merge_into_base {"push":true,"message":"Add pub notes\\n\\nFrom the agent."}' });
  const ask = await until(async () => (await events(task.id)).findLast((e) => e.type === "permission" && e.requestId !== permission.requestId));
  expect(ask.toolCall.title).toBe("Merge into main and push it to GitHub");
  expect((await call("GET", `/api/tasks/${task.id}`)).body.status).toBe("waiting");
  await call("POST", `/api/tasks/${task.id}/permission`, { requestId: ask.requestId, optionId: "merge" });
  await status(task.id, "merged");
  await until(async () => (await events(task.id)).find((e) => e.type === "notice" && e.message === "Merged into main and pushed it to origin."));
  expect((await git(remote, ["show", "main:notes.txt"])).trim()).toBe("pub change");
  expect((await git(remote, ["show", "main:upstream.txt"])).trim()).toBe("upstream");
  expect((await git(remote, ["log", "-1", "--format=%B", "main"])).trim()).toBe("Add pub notes\n\nFrom the agent.");
  expect((await events(task.id)).some((e) => e.update?.content?.text?.startsWith("Shared: The user approved."))).toBe(true);  gh.gitAuthArgs = authArgs;
});

test("agents get the GitHub token for gh and git, over https and ssh, unless turned off", async () => {
  const gh = app.github;
  gh.ghToken = async () => "gho_agents";
  const token = (await gh.token())!;
  expect(token).toBeTruthy();
  const env = await gh.agentEnv({});
  expect(env.GH_TOKEN).toBe(token);
  // git hands the token to github.com through the credential helper, and to no other host.
  const fill = async (host: string) => {
    const proc = Bun.spawn(["git", "credential", "fill"], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" } });
    proc.stdin.write(`protocol=https\nhost=${host}\n\n`);
    proc.stdin.end();
    return new Response(proc.stdout).text();
  };
  expect(await fill("github.com")).toContain(`password=${token}`);
  expect(await fill("example.com")).not.toContain(token);
  // github.com SSH remotes go over https, so they use the token too; other SSH hosts are left alone.
  const resolve = async (url: string) =>
    (await new Response(Bun.spawn(["git", "ls-remote", "--get-url", url], { cwd: root, stdout: "pipe", env: { ...process.env, ...env } }).stdout).text()).trim();
  expect(await resolve("git@github.com:octo/pub.git")).toBe("https://github.com/octo/pub.git");
  expect(await resolve("ssh://git@github.com/octo/pub.git")).toBe("https://github.com/octo/pub.git");
  expect(await resolve("git@gitlab.com:octo/pub.git")).toBe("git@gitlab.com:octo/pub.git");
  const args = await gh.gitAuthArgs("git@github.com:octo/pub.git");
  expect(args).toContain("url.https://github.com/.insteadOf=git@github.com:");
  expect(await gh.gitAuthArgs("git@gitlab.com:octo/pub.git")).toEqual([]);
  expect(await gh.gitAuthArgs("https://github.com/octo/pub.git")).not.toContain("url.https://github.com/.insteadOf=git@github.com:");
  // Config entries already in the environment are kept.
  expect((await gh.agentEnv({ GIT_CONFIG_COUNT: "2" })).GIT_CONFIG_KEY_2).toBe("credential.https://github.com.helper");

  expect((await call("GET", "/api/github")).body.shareWithAgents).toBe(true);
  expect((await call("POST", "/api/github/agents", { on: false })).body.shareWithAgents).toBe(false);
  expect(await gh.agentEnv({})).toEqual({});
  await call("POST", "/api/github/agents", { on: true });
  gh.ghToken = async () => null;
});

test("projects take an uploaded icon, fetch origin, and delete with their threads; archived threads delete in one go", async () => {
  const upstream = join(root, "upstream");
  await Bun.$`mkdir -p ${upstream}`;
  await git(upstream, ["init", "-q", "-b", "main"]);
  await git(upstream, ["commit", "-q", "--allow-empty", "-m", "init"]);
  const dir = join(root, "fetched");
  await git(root, ["clone", "-q", upstream, dir]);
  const project = (await call("POST", "/api/projects", { path: dir })).body;
  expect(project.iconUploaded).toBe(false);

  const png = `data:image/png;base64,${Buffer.from("not really a png").toString("base64")}`;
  const iconed = (await call("POST", `/api/projects/${project.id}/icon`, { icon: png })).body;
  expect(iconed.iconUploaded).toBe(true);
  const res = await fetch(base + iconed.icon, { headers: { cookie } });
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(await res.text()).toBe("not really a png");
  expect((await call("POST", `/api/projects/${project.id}/icon`, { icon: "data:image/svg+xml;base64,PHN2Zz4=" })).status).toBe(400);
  expect((await call("POST", `/api/projects/${project.id}/icon`, { icon: null })).body).toMatchObject({ icon: null, iconUploaded: false });

  await git(upstream, ["commit", "-q", "--allow-empty", "-m", "new upstream work"]);
  expect((await call("POST", `/api/projects/${project.id}/fetch`)).body).toEqual({ ok: true });
  expect((await git(dir, ["rev-parse", "origin/main"])).trim()).toBe((await git(upstream, ["rev-parse", "main"])).trim());

  const open = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "x", start: false })).body;
  const archived = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "y", start: false })).body;
  await call("POST", `/api/tasks/${archived.id}/archive`, { archived: true });
  expect((await call("DELETE", "/api/tasks/archived")).body).toEqual({ removed: 1 });
  expect((await call("GET", `/api/tasks/${archived.id}`)).status).toBe(400);
  expect(existsSync(archived.worktree)).toBe(false);

  expect((await call("DELETE", `/api/projects/${project.id}`)).body).toEqual({ ok: true });
  expect((await call("GET", "/api/projects")).body.some((p: any) => p.id === project.id)).toBe(false);
  expect(existsSync(open.worktree)).toBe(false);
  expect(existsSync(dir)).toBe(true);
});

test("opening a thread over the socket sends its newest page, and a reconnect catches up from its cursor", async () => {
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "paged", start: false })).body;
  for (const text of ["share ../one.md", "share ../two.md"]) {
    const before = ((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).length;
    await call("POST", `/api/tasks/${task.id}/prompt`, { text });
    await until(async () => (((await call("GET", `/api/tasks/${task.id}/events`)).body as any[]).slice(before).some((e) => e.type === "stop") ? true : undefined));
  }
  const all = (await call("GET", `/api/tasks/${task.id}/events`)).body as any[];

  const ws = new WebSocket(`ws://127.0.0.1:${app.server.port}/ws`, { headers: { cookie, origin: base } } as any);
  const inbox: any[] = [];
  ws.onmessage = (e) => inbox.push(JSON.parse(String(e.data)));
  await new Promise((resolve) => (ws.onopen = resolve));
  const next = (type: string) => until(async () => inbox.find((m) => m.type === type && (inbox.splice(inbox.indexOf(m), 1), true)));

  ws.send(JSON.stringify({ type: "subscribe", taskId: task.id, after: 0 }));
  const page = await next("history");
  expect(page.before).toBeNull();
  expect(page.events.map((e: any) => e.seq)).toEqual(all.filter((e) => e.update?.sessionUpdate !== "available_commands_update").map((e) => e.seq));

  const cursor = all.findLast((e) => e.type === "prompt").seq;
  ws.send(JSON.stringify({ type: "subscribe", taskId: task.id, after: cursor }));
  const catchup = await next("catchup");
  expect(catchup.events.map((e: any) => e.seq)).toEqual(page.events.filter((e: any) => e.seq > cursor).map((e: any) => e.seq));
  ws.close();

  const older = (await call("GET", `/api/tasks/${task.id}/history?before=${cursor}`)).body;
  expect(older).toEqual({ events: page.events.filter((e: any) => e.seq < cursor), before: null });
});

test("a preview's WebSockets pass through the proxy, with the app's chosen subprotocol and without ATAC's cookies", async () => {
  const seen: { cookie: string | null; forwardedHost: string | null }[] = [];
  const echo = Bun.serve<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      seen.push({ cookie: req.headers.get("cookie"), forwardedHost: req.headers.get("x-forwarded-host") });
      return server.upgrade(req, { data: undefined, headers: { "sec-websocket-protocol": "chat" } }) ? undefined : new Response("no", { status: 400 });
    },
    websocket: {
      open: (ws) => void ws.send("hello from the app"),
      message: (ws, m) => (String(m) === "bye" ? ws.close(4001, "done") : void ws.send(`echo ${m}`)),
    },
  });
  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "ws preview", start: false })).body;
  // Stand in for a running Compose project: the proxy only needs the app's port and a signed-in preview cookie.
  const previews = app.previews as any;
  previews.states.set(task.id, { status: "running", url: null, error: null, hostPort: echo.port, proxyPort: null, setupDone: true, log: "" });
  previews.tokens.set(task.id, "preview-token");
  const host = `${task.id}.localhost:${app.server.port}`;

  const ws = new WebSocket(`ws://127.0.0.1:${app.server.port}/socket?x=1`, {
    headers: { host, cookie: `${cookie}; atac_preview_${task.id}=preview-token; theme=dark` },
    protocols: ["chat", "other"],
  } as any);
  const inbox: string[] = [];
  const closed = new Promise<CloseEvent>((resolve) => (ws.onclose = resolve));
  ws.onmessage = (e) => inbox.push(String(e.data));
  await new Promise((resolve) => (ws.onopen = resolve));
  expect(ws.protocol).toBe("chat");
  ws.send("ping");
  await until(async () => (inbox.length >= 2 ? true : undefined));
  expect(inbox).toEqual(["hello from the app", "echo ping"]);
  expect(seen[0]).toEqual({ cookie: "theme=dark", forwardedHost: host });
  ws.send("bye");
  expect((await closed).code).toBe(4001);

  const refused = new WebSocket(`ws://127.0.0.1:${app.server.port}/socket`, { headers: { host } } as any);
  await new Promise((resolve) => ((refused.onerror = resolve), (refused.onclose = resolve)));
  expect(refused.readyState).toBe(WebSocket.CLOSED);
  expect(seen).toHaveLength(1);
  previews.states.delete(task.id);
  echo.stop(true);
});

test("agents that support ACP quota report it when a session starts and push changes later", async () => {
  const quota = async () => ((await call("GET", "/api/agents")).body as any[]).find((a) => a.id === "fake").quota;
  const fiveHour = async () => (await quota())?.pools[0]?.meters[0]?.usedPercent;
  await call("POST", "/api/agents/fake/probe");
  expect(await until(async () => ((await fiveHour()) === 5 ? true : undefined))).toBe(true);
  expect((await quota()).pools[0]).toMatchObject({ poolId: "plan", label: "Plan usage", meters: [{ meterId: "five_hour", label: "5-hour limit" }] });

  const [project] = (await call("GET", "/api/projects")).body;
  const task = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "quota", start: false })).body;
  await call("POST", `/api/tasks/${task.id}/prompt`, { text: "use 85% of the plan" });
  expect(await until(async () => ((await fiveHour()) === 85 ? true : undefined))).toBe(true);
  await call("POST", `/api/tasks/${task.id}/discard`);
});
