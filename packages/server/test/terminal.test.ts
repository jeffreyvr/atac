import type { TerminalInfo, TerminalServerMessage } from "@atac/shared";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { startServer } from "../src/server.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "atac-term-")));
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
  return res.json() as Promise<any>;
};

let task: { id: string };
let main: TerminalInfo;
beforeAll(async () => {
  const ok = await fetch(`${base}/auth/local?token=test-token`, { redirect: "manual" });
  cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
  const project = await call("POST", "/api/projects", { path: repo });
  task = await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "terminal" });
  main = await call("POST", `/api/tasks/${task.id}/terminals`, { first: true });
});

function connect(term = main.id, headers: Record<string, string> = { cookie, origin: base }) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws/terminal?task=${task.id}&term=${term}&cols=120&rows=30`, { headers } as any);
  ws.binaryType = "arraybuffer";
  const decoder = new TextDecoder();
  const conn = { ws, output: "", control: [] as TerminalServerMessage[], closed: false, opened: false };
  ws.onopen = () => (conn.opened = true);
  ws.onmessage = (e) => {
    if (typeof e.data === "string") conn.control.push(JSON.parse(e.data));
    else conn.output += decoder.decode(e.data, { stream: true });
  };
  ws.onclose = () => (conn.closed = true);
  ws.onerror = () => {};
  return conn;
}

type Conn = ReturnType<typeof connect>;
const type = (conn: ReturnType<typeof connect>, text: string) => conn.ws.send(new TextEncoder().encode(text));

async function until(fn: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

test("the shell runs in the task's worktree", async () => {
  const conn = connect();
  await until(() => conn.control.some((m) => m.type === "attached"));
  type(conn, "pwd\r");
  const worktree = join(root, "data", "worktrees", task.id);
  await until(() => conn.output.includes(`\n${worktree}`) || conn.output.includes(`\r${worktree}`));
  conn.ws.close();
});

test("a reconnect reattaches to the same shell and replays its output", async () => {
  const first = connect();
  await until(() => first.control.some((m) => m.type === "attached"));
  expect(first.control[0]).toEqual({ type: "attached", fresh: false, replay: true });
  type(first, "echo marker-$((6*7))\r");
  await until(() => first.output.includes("marker-42"));
  first.ws.close();
  await until(() => first.closed);

  const second = connect();
  await until(() => second.output.includes("marker-42"));
  expect(second.control[0]).toEqual({ type: "attached", fresh: false, replay: true });
  second.ws.close();
});

test("connections without a session or from another origin are refused", async () => {
  const url = `${base}/ws/terminal?task=${task.id}&term=${main.id}`;
  const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };
  expect((await fetch(url, { headers: { ...upgrade, origin: base } })).status).toBe(401);
  expect((await fetch(url, { headers: { ...upgrade, cookie: "atac_session=forged", origin: base } })).status).toBe(401);
  expect((await fetch(url, { headers: { ...upgrade, cookie, origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(url, { headers: { ...upgrade, cookie } })).status).toBe(403);

  const evil = connect(main.id, { cookie, origin: "https://evil.example" });
  await until(() => evil.closed);
  expect(evil.opened).toBe(false);

  const list = `${base}/api/tasks/${task.id}/terminals`;
  expect((await fetch(list)).status).toBe(401);
  expect((await fetch(list, { method: "POST", headers: { origin: base } })).status).toBe(401);
  expect((await fetch(list, { method: "POST", headers: { cookie, origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(list, { method: "POST", headers: { cookie } })).status).toBe(403);
  expect((await fetch(`${list}/${main.id}`, { method: "DELETE", headers: { cookie, origin: "https://evil.example" } })).status).toBe(403);
  expect((await call("GET", `/api/tasks/${task.id}/terminals`)).map((t: TerminalInfo) => t.id)).toEqual([main.id]);
});

test("creating with first returns the existing terminal instead of adding one", async () => {
  expect(await call("POST", `/api/tasks/${task.id}/terminals`, { first: true })).toEqual(main);
  expect(main.name).toBe("Terminal 1");
});

async function shellAndJob(conn: Conn) {
  const tag = Math.random().toString(36).slice(2, 8);
  type(conn, `sleep 300 & echo pids-${tag}-$$-$!\r`);
  const pids = new RegExp(`pids-${tag}-(\\d+)-(\\d+)`);
  await until(() => pids.test(conn.output));
  return conn.output.match(pids)!.slice(1).map(Number) as [number, number];
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("two terminals in a task are independent, and closing one ends only that one", async () => {
  const second: TerminalInfo = await call("POST", `/api/tasks/${task.id}/terminals`);
  expect(second.name).toBe("Terminal 2");
  expect(second.id).not.toBe(main.id);
  expect(await call("GET", `/api/tasks/${task.id}/terminals`)).toEqual([main, second]);

  const a = connect(main.id);
  const b = connect(second.id);
  await until(() => a.control.some((m) => m.type === "attached") && b.control.some((m) => m.type === "attached"));
  expect(b.control[0]).toMatchObject({ type: "attached", fresh: true });
  type(a, "echo only-a-$((2+3))\r");
  type(b, "echo only-b-$((3+4))\r");
  await until(() => a.output.includes("only-a-5") && b.output.includes("only-b-7"));
  await Bun.sleep(300);
  expect(a.output).not.toContain("only-b");
  expect(b.output).not.toContain("only-a");

  type(b, "printf '\\033]0;title-%s\\007' $((5*5))\r");
  await until(() => b.output.includes("title-25"));
  expect((await call("GET", `/api/tasks/${task.id}/terminals`)).map((t: TerminalInfo) => t.title)).toEqual([null, "title-25"]);

  const [shellA, jobA] = await shellAndJob(a);
  const [shellB, jobB] = await shellAndJob(b);
  expect(await call("DELETE", `/api/tasks/${task.id}/terminals/${second.id}`)).toEqual({ ok: true });
  await until(() => b.control.some((m) => m.type === "exit"));
  expect(b.control.at(-1)).toEqual({ type: "exit", reason: "removed", code: null });
  await until(() => !alive(shellB) && !alive(jobB));
  expect(alive(shellA)).toBe(true);
  expect((await call("GET", `/api/tasks/${task.id}/terminals`)).map((t: TerminalInfo) => t.id)).toEqual([main.id]);

  type(a, "echo still-$((4*4))\r");
  await until(() => a.output.includes("still-16"));
  const gone = connect(second.id);
  await until(() => gone.control.length > 0);
  expect(gone.control[0]).toEqual({ type: "exit", reason: "removed", code: null });
  gone.ws.close();
  a.ws.close();
  process.kill(jobA);
});

test("exiting the shell ends it, and the client can start a new one", async () => {
  const conn = connect();
  await until(() => conn.control.some((m) => m.type === "attached"));
  type(conn, "exit 3\r");
  await until(() => conn.control.some((m) => m.type === "exit"));
  expect(conn.control.at(-1)).toEqual({ type: "exit", reason: "exited", code: 3 });

  conn.ws.send(JSON.stringify({ type: "restart" }));
  await until(() => conn.control.some((m) => m.type === "attached" && m.fresh));
  type(conn, "echo again-$((1+1))\r");
  await until(() => conn.output.includes("again-2"));
  conn.ws.close();
});

test("discarding the task ends all of its shells and their jobs", async () => {
  const other: TerminalInfo = await call("POST", `/api/tasks/${task.id}/terminals`);
  const a = connect(main.id);
  const b = connect(other.id);
  await until(() => a.control.some((m) => m.type === "attached") && b.control.some((m) => m.type === "attached"));
  const pids = [...(await shellAndJob(a)), ...(await shellAndJob(b))];
  expect(pids.every(alive)).toBe(true);

  await call("POST", `/api/tasks/${task.id}/discard`);
  await until(() => a.control.some((m) => m.type === "exit") && b.control.some((m) => m.type === "exit"));
  expect(a.control.at(-1)).toEqual({ type: "exit", reason: "closed", code: null });
  expect(b.control.at(-1)).toEqual({ type: "exit", reason: "closed", code: null });
  await until(() => !pids.some(alive));
  expect(await call("GET", `/api/tasks/${task.id}/terminals`)).toEqual([]);

  expect((await call("POST", `/api/tasks/${task.id}/terminals`)).error).toContain("closed");
  const again = connect(main.id);
  await until(() => again.control.length > 0);
  expect(again.control[0]).toEqual({ type: "exit", reason: "closed", code: null });
  again.ws.close();
});
