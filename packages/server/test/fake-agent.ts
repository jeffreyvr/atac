import { agent, ndJsonStream, PROTOCOL_VERSION, type McpServer, type PermissionOption, type RequestPermissionResponse, type SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const sessions = new Map<string, { cwd: string; config: Record<string, string>; mode: string; mcpServers: McpServer[] }>();

const legacyModes = (currentModeId: string) => ({
  currentModeId,
  availableModes: [
    { id: "ask", name: "Ask" },
    { id: "code", name: "Code" },
    { id: "plan", name: "Plan" },
  ],
});

async function callMcpTool(server: McpServer, name: string, args: unknown, giveUpAfterMs?: number): Promise<any> {
  if (!("command" in server)) throw new Error("only stdio MCP servers");
  const proc = Bun.spawn([server.command, ...server.args], {
    env: { ...process.env, ...Object.fromEntries(server.env.map((e) => [e.name, e.value])) },
    stdin: "pipe",
    stdout: "pipe",
  });
  const send = (msg: unknown) => proc.stdin.write(`${JSON.stringify(msg)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
  if (giveUpAfterMs) {
    await Bun.sleep(giveUpAfterMs);
    proc.kill();
    return { isError: true, content: [{ type: "text", text: "timed out" }] };
  }
  let buf = "";
  for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
    buf += chunk;
    for (const line of buf.split("\n").slice(0, -1)) {
      const msg = JSON.parse(line);
      if (msg.id === 2) {
        proc.kill();
        return msg.result;
      }
    }
    buf = buf.slice(buf.lastIndexOf("\n") + 1);
  }
  throw new Error("MCP server exited");
}

const configOptions = (config: Record<string, string>): SessionConfigOption[] => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: config.model!,
    options: [
      { value: "fast", name: "Fast" },
      { value: "smart", name: "Smart" },
    ],
  },
  {
    id: "effort",
    name: "Reasoning",
    category: "thought_level",
    type: "select",
    currentValue: config.effort!,
    options: [{ group: "levels", name: "Levels", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }],
  },
];

const quotaPools = (usedPercent: number) => [
  { poolId: "plan", label: "Plan usage", meters: [{ meterId: "five_hour", label: "5-hour limit", usedPercent, window: "PT5H", resetsAt: "2030-01-01T00:00:00Z" }] },
];

const app = agent({ name: "fake" })
  .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, quota: {} } }))
  .onRequest("quota/status", () => ({ pools: quotaPools(5) }))
  .onRequest("session/new", ({ params }) => {
    const sessionId = crypto.randomUUID();
    const config = { model: "fast", effort: "low" };
    sessions.set(sessionId, { cwd: params.cwd, config, mode: "ask", mcpServers: params.mcpServers });
    return { sessionId, configOptions: configOptions(config), modes: legacyModes("ask") };
  })
  .onRequest("session/set_mode", ({ params }) => {
    sessions.get(params.sessionId)!.mode = params.modeId;
    return {};
  })
  .onRequest("session/set_config_option", ({ params }) => {
    const { config } = sessions.get(params.sessionId)!;
    config[params.configId] = String(params.value);
    return { configOptions: configOptions(config) };
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    const session = sessions.get(params.sessionId)!;
    const { cwd, config, mcpServers } = session;
    const text = params.prompt.findLast((b) => b.type === "text")?.text ?? "";
    if (text === "which mode" || text === "leave plan mode") {
      if (text === "leave plan mode") {
        session.mode = "code";
        await client.notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "code" } });
      }
      await client.notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `mode ${session.mode}` } } });
      return { stopReason: "end_turn" as const };
    }
    const used = text.match(/^use (\d+)% of the plan$/);
    if (used) {
      await client.notify("quota/status_update", { pools: quotaPools(Number(used[1])) });
      return { stopReason: "end_turn" };
    }
    const tool = text.match(/^(share|screenshot|tool|retry) (\S+) ?(.*)$/);
    const publish = text.match(/^The user pressed .+ in Review\. Call the atac tool (\w+)/);
    if (tool || publish) {
      const atac = mcpServers.find((s) => s.name === "atac");
      const written = { message: "Add notes\n\nWritten by the fake agent.", title: "Add notes", body: "Written by the fake agent.", push: text.includes("push set to true") };
      const [name, args] = publish
        ? [publish[1]!, written]
        : tool![1] === "tool" || tool![1] === "retry"
          ? [tool![2]!, JSON.parse(tool![3] || "{}")]
          : tool![1] === "share"
            ? ["share_file", { path: tool![2], caption: "Here it is" }]
            : ["screenshot_preview", { path: tool![2], width: 640, height: 480 }];
      if (atac && tool?.[1] === "retry") await callMcpTool(atac, name, args, 1000);
      const result = atac ? await callMcpTool(atac, name, args) : { content: [{ type: "text", text: "no atac MCP server" }] };
      const reply = result.content.map((c: any) => c.text ?? c.type).join(" ");
      const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
      await client.notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${result.isError ? "Failed" : "Shared"}: ${reply}` } } });
      await client.notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "image", mimeType: "image/png", data: pixel } } });
      return { stopReason: "end_turn" as const };
    }
    const blocks = params.prompt
      .map((b) =>
        b.type === "image"
          ? `image(${b.mimeType}, ${Buffer.from(b.data, "base64").length} bytes)`
          : b.type === "resource_link"
            ? `resource_link(${b.name} @ ${b.uri})`
            : b.type === "text" && b.text.startsWith("You are working in an ATAC task")
              ? "brief"
              : b.type,
      )
      .join(" + ");
    const toolCall = { toolCallId: "t1", title: "Write notes.txt", kind: "edit" as const, status: "pending" as const };
    await client.notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", ...toolCall } });
    const answer = await client.request<RequestPermissionResponse>("session/request_permission", {
      sessionId: params.sessionId,
      toolCall,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ] satisfies PermissionOption[],
    });
    const allowed = answer.outcome.outcome === "selected" && answer.outcome.optionId === "allow";
    if (allowed) appendFileSync(join(cwd, "notes.txt"), `${text}\n`);
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: allowed ? "completed" : "failed" },
    });
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${allowed ? "Wrote notes.txt" : "Skipped"} (model ${config.model}, effort ${config.effort}); got ${blocks}` } },
    });
    return { stopReason: "end_turn" as const };
  })
  .onNotification("session/cancel", () => {});

const stdout = new WritableStream<Uint8Array>({ write: (c) => void process.stdout.write(c) });
const stdin = Bun.stdin.stream();
await app.connect(ndJsonStream(stdout, stdin)).closed;
