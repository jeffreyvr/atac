// A preview-only agent that replays a realistic working session, so the chat shows the shapes a
// real agent produces: thoughts, prose with code, grouped reads and searches, commands, a failure.
import { agent, ndJsonStream, PROTOCOL_VERSION, type SessionNotification } from "@agentclientprotocol/sdk";

type Update = SessionNotification["update"];

const say = (text: string): Update => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const think = (text: string): Update => ({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
let n = 0;
const tool = (kind: "read" | "search" | "execute" | "edit" | "fetch", title: string, status: "completed" | "failed" = "completed"): Update[] => {
  const toolCallId = `c${++n}`;
  return [
    { sessionUpdate: "tool_call", toolCallId, title, kind, status: "pending" },
    { sessionUpdate: "tool_call_update", toolCallId, status },
  ];
};

const script = (): Update[] => [
  think("The user wants the job scheduler to coexist with another plugin that ships the same library. I should look at how it boots and stores its schedule before proposing anything."),
  say("I'll start by inspecting how `wp-job-scheduler` boots, stores its schedule, and unschedules jobs, so the fix matches the actual code rather than the hypothesis alone."),
  ...tool("read", "Read src/Scheduler.php"),
  ...tool("read", "Read src/Boot.php"),
  ...tool("search", "Search for update_option\\(.*schedule"),
  ...tool("read", "Read src/Jobs/Registry.php"),
  ...tool("search", "Search for wp_unschedule_event"),
  say(
    "The library is a singleton whose `boot()` reconciles one shared schedule option. Two plugins that bundle it overwrite each other's jobs on every request.\n\nI'll check how callers use it and whether any tests already point at a safer split.",
  ),
  ...tool("read", "Read tests/SchedulerTest.php"),
  ...tool("execute", "git log --oneline -- src/Scheduler.php"),
  ...tool("execute", "composer test", "failed"),
  say("PHP isn't installed in this environment yet. I'll set that up, then implement the isolation fix against the real boot and schedule code."),
  ...tool("execute", "apt-get install -y php-cli composer"),
  ...tool("execute", "composer install"),
  ...tool("edit", "Edit src/Scheduler.php"),
  ...tool("edit", "Edit src/Boot.php"),
  ...tool("execute", "composer test"),
  say(
    "Each plugin now gets its own schedule option, keyed by the plugin's slug:\n\n- `boot()` takes a namespace and reads `wpjs_schedule_{namespace}`\n- Unscheduling only touches jobs from that namespace\n- Existing installs migrate the old shared option on first boot\n\nAll 42 tests pass.",
  ),
];

const app = agent({ name: "demo" })
  .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: false, promptCapabilities: { image: true } } }))
  .onRequest("session/new", () => ({ sessionId: crypto.randomUUID() }))
  .onRequest("session/prompt", async ({ params, client }) => {
    for (const update of script()) await client.notify("session/update", { sessionId: params.sessionId, update });
    return { stopReason: "end_turn" as const };
  })
  .onNotification("session/cancel", () => {});

const stdout = new WritableStream<Uint8Array>({ write: (c) => void process.stdout.write(c) });
await app.connect(ndJsonStream(stdout, Bun.stdin.stream())).closed;
