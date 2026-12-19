import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startServer } from "../../packages/server/src/server.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const root = "/tmp/atac-demo";
const BACK = "http://127.0.0.1:7421";
rmSync(root, { recursive: true, force: true });
const localToken = crypto.randomUUID();

const app = startServer({
  dataDir: join(root, "data"),
  host: "127.0.0.1",
  port: 7421,
  localToken,
  webDir: process.env.ATAC_WEB_DIR ?? join(repoRoot, "packages/web/dist"),
  agents: [
    { id: "demo", name: "Demo agent", command: [process.execPath, join(repoRoot, "packages/server/test/fake-agent.ts")] },
    { id: "session", name: "Demo session", command: [process.execPath, join(repoRoot, "packages/server/test/demo-agent.ts")] },
  ],
});
app.github.ghToken = async () => null;

const login = await fetch(`${BACK}/auth/local?token=${localToken}`, { redirect: "manual" });
const session = login.headers.get("set-cookie")?.match(/atac_session=([^;]+)/)?.[1];
if (!session) throw new Error("Could not sign in to the demo ATAC");
const cookie = `atac_session=${session}`;

const api = async (path: string, body: unknown) => {
  const res = await fetch(BACK + path, { method: "POST", headers: { cookie, origin: BACK, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
};

const git = (cwd: string, args: string[]) => {
  const r = Bun.spawnSync(["git", "-c", "user.name=Demo", "-c", "user.email=demo@example.com", ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
};

const DISTINCT_UPDATED_AT_MS = 2;

const PROJECTS_OLDEST_FIRST: Record<string, string[]> = {
  atac: [
    "Some UI things I notice",
    "I worked on this project via the terminal",
    "Seems notifications don't work on iPhone",
    "When I want to merge or push",
    "Can you think of a mechanism for previews",
    "Is it possible to have ATAC use skills",
    "When I merge and push this it fails",
    "What our workflow does can we improve",
    "Do you think we should also be able to just work on a branch",
  ],
  website: ["Add a changelog page", "Fix the dark mode logo", "Update the pricing page copy"],
  "mobile-app": ["Add haptics to the tab bar", "Crash when opening settings offline"],
};

const projectIds: Record<string, string> = {};
for (const [name, titles] of Object.entries(PROJECTS_OLDEST_FIRST)) {
  const dir = join(root, "projects", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "Initial commit"]);
  git(dir, ["branch", "develop"]);
  const project = await api("/api/projects", { path: dir });
  projectIds[name] = project.id;
  if (name === "mobile-app")
    await api("/api/tasks", {
      projectId: project.id,
      agentId: "session",
      title: "Make the job scheduler coexist with other plugins",
      prompt: "Two plugins bundle wp-job-scheduler and they keep wiping each other's jobs. Can you make them coexist?",
      start: true,
    });
  for (const title of titles) {
    await api("/api/tasks", { projectId: project.id, agentId: "demo", prompt: "", title, start: false });
    await Bun.sleep(DISTINCT_UPDATED_AT_MS);
  }
}

// A task whose agent ran the project's tests, once failing and once passing, for the chat's and Review's test cards.
const tested = await api("/api/tasks", { projectId: projectIds.website, agentId: "demo", prompt: "", title: "Validate the signup form", start: false });
writeFileSync(join(tested.worktree, "signup.ts"), "export const validEmail = (s: string) => /^[^@\\s]+@[^@\\s]+$/.test(s);\n");
const addToTested = (data: unknown) => (app.tasks as unknown as { append(id: string, data: unknown): void }).append(tested.id, data);
const say = (text: string) => addToTested({ type: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const phpunit = "php vendor/bin/phpunit";
addToTested({ type: "prompt", text: "Validate the email on the signup form, and run the tests before you're done." });
say("I added the email check. Running the tests in a throwaway copy of the app.");
addToTested({ type: "test_run", runId: "demo1", status: "running", command: phpunit, isolated: true });
addToTested({
  type: "test_run",
  runId: "demo1",
  status: "failed",
  command: phpunit,
  isolated: true,
  exitCode: 1,
  durationMs: 48_200,
  output: "PHPUnit 11.5.2\n\n..F.......\n\n1) Tests\\Feature\\SignupTest::test_rejects_invalid_email\nFailed asserting that 302 is identical to 422.\n\nFAILURES!\nTests: 10, Assertions: 24, Failures: 1.\n",
});
say("One test failed: the form redirected instead of answering 422. I fixed the response and ran them again.");
addToTested({ type: "test_run", runId: "demo2", status: "running", command: phpunit, isolated: true });
addToTested({ type: "test_run", runId: "demo2", status: "passed", command: phpunit, isolated: true, exitCode: 0, durationMs: 46_900, output: "PHPUnit 11.5.2\n\n..........\n\nOK (10 tests, 25 assertions)\n" });
mkdirSync(join(tested.worktree, "routes"), { recursive: true });
writeFileSync(join(tested.worktree, "routes/web.php"), Array.from({ length: 60 }, (_, i) => `Route::get('/page-${i + 1}', [PageController::class, 'show']);\n`).join(""));
say("All 10 tests pass now. The check is in `signup.ts:1`, and the signup routes are `routes/web.php:34-36`.");
addToTested({ type: "stop", stopReason: "end_turn" });

// A thread as long as the longest real ones (about 2,000 events, megabytes of tool output) to try history paging on.
const LONG_TURNS = 40;
const long = await api("/api/tasks", { projectId: projectIds.atac, agentId: "demo", prompt: "", title: "A long thread to scroll back through", start: false });
const append = (data: unknown) => (app.tasks as unknown as { append(id: string, data: unknown): void }).append(long.id, data);
const output = (turn: number, i: number) => `$ bun test packages/server (turn ${turn}, run ${i})\n` + "ok  some test that passed\n".repeat(800);
for (let turn = 1; turn <= LONG_TURNS; turn++) {
  append({ type: "prompt", text: `Turn ${turn}: keep going with the next part of the change.` });
  for (const word of `Turn ${turn}. Looking at what's left, then running the tests again. `.split(/(?<= )/)) append({ type: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } } });
  for (let i = 1; i <= 12; i++) {
    const toolCallId = `t${turn}-${i}`;
    append({ type: "update", update: { sessionUpdate: "tool_call", toolCallId, title: `bun test packages/server # turn ${turn}, run ${i}`, kind: "execute", status: "pending", rawInput: { command: "bun test packages/server" } } });
    const text = output(turn, i);
    append({ type: "update", update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed", rawOutput: text, content: [{ type: "content", content: { type: "text", text } }], _meta: { claudeCode: { toolResponse: { stdout: text } } } } });
  }
  for (const word of `Done with turn ${turn}: all tests pass.`.split(/(?<= )/)) append({ type: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } } });
  append({ type: "update", update: { sessionUpdate: "usage_update", used: 4000 * turn, size: 200_000 } });
  append({ type: "stop", stopReason: "end_turn" });
}
const select = (id: string, name: string, category: string, currentValue: string, choices: [string, string][]) => ({
  id, name, category, type: "select" as const, currentValue, options: choices.map(([value, name]) => ({ value, name })),
});
app.tasks.agentStore.setOptions("demo", [
  select("model", "Model", "model", "default", [["default", "Default (recommended)"], ["opus", "Opus 5.5"], ["sonnet", "Sonnet 5.5"], ["haiku", "Haiku 5.5"]]),
  select("effort", "Effort", "thought_level", "default", [["default", "Default"], ["low", "Low"], ["medium", "Medium"], ["high", "High"]]),
]);
const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
app.tasks.agentStore.reportQuota("demo", [
  {
    poolId: "plan",
    label: "Plan usage",
    meters: [
      { meterId: "five_hour", label: "5-hour limit", usedPercent: 84, window: "PT5H", resetsAt: hours(2.5), status: "warning" },
      { meterId: "seven_day", label: "Weekly limit", usedPercent: 31, window: "P7D", resetsAt: hours(80) },
    ],
  },
  { poolId: "seven_day_opus", label: "Opus weekly", meters: [{ meterId: "seven_day", label: "Weekly limit", usedPercent: 12, resetsAt: hours(80) }] },
  { poolId: "extra_usage", label: "Extra usage", meters: [{ meterId: "monthly_cap", label: "Monthly spend limit", used: 4.2, limit: 50, unit: "USD" }] },
]);

type Socket = { path: string; upstream?: WebSocket; queue: (string | ArrayBuffer | Uint8Array)[] };

function asSameOrigin(headers: Headers, back: string): Headers {
  headers.delete("host");
  if (headers.has("origin")) headers.set("origin", back);
  return headers;
}

function withSession(headers: Headers, cookie: string): Headers {
  const others = (headers.get("cookie") ?? "").split(/;\s*/).filter((c) => c && !c.startsWith("atac_session="));
  headers.set("cookie", [cookie, ...others].join("; "));
  return headers;
}

function autoSignInProxy(port: number, back: string, cookie: string) {
  const backWs = back.replace(/^http/, "ws");
  Bun.serve<Socket>({
    hostname: "0.0.0.0",
    port,
    async fetch(req, server) {
      const url = new URL(req.url);
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket")
        return server.upgrade(req, { data: { path: url.pathname + url.search, queue: [] } }) ? undefined : new Response("Upgrade failed", { status: 400 });
      const res = await fetch(back + url.pathname + url.search, {
        method: req.method,
        headers: withSession(asSameOrigin(new Headers(req.headers), back), cookie),
        body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
        redirect: "manual",
      });
      const headers = new Headers(res.headers);
      headers.delete("set-cookie");
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(res.body, { status: res.status, headers });
    },
    websocket: {
      open(ws) {
        const upstream = new WebSocket(backWs + ws.data.path, { headers: { cookie, origin: back } } as any);
        upstream.binaryType = "arraybuffer";
        upstream.onopen = () => {
          for (const m of ws.data.queue) upstream.send(m);
          ws.data.queue = [];
        };
        upstream.onmessage = (e) => ws.send(e.data as string | ArrayBuffer);
        upstream.onclose = () => ws.close();
        ws.data.upstream = upstream;
      },
      message(ws, message) {
        const up = ws.data.upstream;
        if (up?.readyState === WebSocket.OPEN) up.send(message);
        else ws.data.queue.push(message);
      },
      close(ws) {
        ws.data.upstream?.close();
      },
    },
  });
}

autoSignInProxy(7420, BACK, cookie);
console.log("Demo ATAC is ready on :7420");
