import type { Database } from "bun:sqlite";
import { selectChoices, type McpToken, type McpTokenAccess, type Task } from "@atac/shared";
import type { AgentStore } from "./agents.ts";
import { UserError } from "./errors.ts";
import { latestTurn, type TaskManager } from "./tasks.ts";

const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const randomPart = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");

type TokenRow = { id: string; name: string; access: McpTokenAccess; created_at: number; last_used_at: number | null };
const toToken = (r: TokenRow): McpToken => ({ id: r.id, name: r.name, access: r.access, createdAt: r.created_at, lastUsedAt: r.last_used_at });

export class McpTokens {
  constructor(private db: Database) {}

  list(): McpToken[] {
    return this.db.query<TokenRow, []>("SELECT id, name, access, created_at, last_used_at FROM mcp_tokens ORDER BY created_at").all().map(toToken);
  }

  create(name: unknown, access: unknown): { token: McpToken; secret: string } {
    const label = typeof name === "string" ? name.trim().slice(0, 60) : "";
    if (!label) throw new UserError("Name the connection");
    if (access !== "read" && access !== "write") throw new UserError("Pick what the connection may do");
    const id = randomPart().slice(0, 12);
    const secret = `atac_${randomPart()}`;
    this.db.run("INSERT INTO mcp_tokens (id, name, token_hash, access, created_at) VALUES (?, ?, ?, ?, ?)", [id, label, sha256(secret), access, Date.now()]);
    return { token: this.list().find((t) => t.id === id)!, secret };
  }

  revoke(id: string) {
    this.db.run("DELETE FROM mcp_tokens WHERE id = ?", [id]);
  }

  check(secret: string): McpTokenAccess | null {
    const row = this.db.query<TokenRow, [string]>("SELECT id, access FROM mcp_tokens WHERE token_hash = ?").get(sha256(secret));
    if (!row) return null;
    this.db.run("UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?", [Date.now(), row.id]);
    return row.access;
  }
}

type Tool = { name: string; description: string; write?: boolean; inputSchema: object };

const threadId = { type: "string", description: "The thread ID from start_thread or list_threads." };

const TOOLS: Tool[] = [
  { name: "list_projects", description: "List the projects (git repositories) on this ATAC server.", inputSchema: { type: "object", properties: {} } },
  {
    name: "list_agents",
    description: "List the coding agents ATAC can run, with the config options each accepts in start_thread, such as model and reasoning effort.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_threads",
    description: "List threads, newest activity first. Each thread is one task: an agent working in its own git worktree of a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Only this project, by ID or name." },
        status: { type: "string", enum: ["running", "waiting", "idle", "error", "merged", "discarded"], description: "Only threads with this status." },
        limit: { type: "number", description: "At most this many, 1 to 100. Defaults to 20." },
      },
    },
  },
  {
    name: "start_thread",
    write: true,
    description:
      "Start a new thread: ATAC creates a git worktree of the project and gives the prompt to a coding agent. Returns at once; " +
      "follow it with wait_for_thread or get_thread. The user can watch and review it in ATAC at the returned url.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "The project, by ID or name." },
        prompt: { type: "string", description: "What the agent should do." },
        agent: { type: "string", description: "The agent, by ID or name. Defaults to the first one in list_agents." },
        branch: { type: "string", description: "The branch to start from and merge into later, such as develop. Defaults to the one checked out in the project folder." },
        config: {
          type: "object",
          description: 'Agent config options by ID, such as {"model": "gpt-5", "reasoning_effort": "high"}. list_agents shows the choices.',
          additionalProperties: { type: ["string", "boolean"] },
        },
      },
      required: ["project", "prompt"],
    },
  },
  {
    name: "get_thread",
    description: "Get a thread's status, the agent's latest reply, a pending permission request, and the files it changed.",
    inputSchema: { type: "object", properties: { thread: threadId }, required: ["thread"] },
  },
  {
    name: "wait_for_thread",
    description:
      "Wait until the agent stops working on a thread: it finished its turn, needs the user, or failed. Returns the same as get_thread, " +
      "or the current state when the time runs out; call it again to keep waiting.",
    inputSchema: {
      type: "object",
      properties: { thread: threadId, timeout_seconds: { type: "number", description: "1 to 110. Defaults to 50." } },
      required: ["thread"],
    },
  },
  {
    name: "send_message",
    write: true,
    description: "Send the thread's agent a follow-up message. While the agent works, the message waits and goes out when its turn ends.",
    inputSchema: { type: "object", properties: { thread: threadId, text: { type: "string" } }, required: ["thread", "text"] },
  },
];

const BUSY = new Set(["running"]);

export class RemoteMcp {
  constructor(
    private tokens: McpTokens,
    private tasks: TaskManager,
    private agents: AgentStore,
  ) {}

  async handle(req: Request, appUrl: string): Promise<Response> {
    const secret = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const access = secret ? this.tokens.check(secret) : null;
    if (!access)
      return Response.json(
        { error: "Make a token in ATAC under Settings, Connections, and send it as a Bearer token" },
        { status: 401, headers: { "www-authenticate": 'Bearer realm="atac"' } },
      );
    // Streamable HTTP's optional server-to-client stream; ATAC sends nothing unprompted.
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });

    let msg: { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
    try {
      msg = await req.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    if (msg.id === undefined || msg.id === null || !msg.method) return new Response(null, { status: 202 });
    const reply = (body: object) => Response.json({ jsonrpc: "2.0", id: msg.id, ...body });

    switch (msg.method) {
      case "initialize":
        return reply({
          result: {
            protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "atac", version: "0.1.0" },
            instructions:
              "ATAC runs coding agents on the user's projects. Start a thread with start_thread, then wait_for_thread until it is done, " +
              "and report the agent's reply and the thread's url to the user. The user reviews and merges changes in ATAC.",
          },
        });
      case "ping":
        return reply({ result: {} });
      case "tools/list":
        return reply({ result: { tools: TOOLS.filter((t) => access === "write" || !t.write).map(({ write: _, ...t }) => t) } });
      case "tools/call": {
        const name = String(msg.params?.name);
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) return reply({ error: { code: -32602, message: `Unknown tool ${name}` } });
        if (tool.write && access !== "write") return reply({ result: text(`This connection is read-only, so it can't ${name.replace("_", " ")}.`, true) });
        try {
          const result = await this.call(name, msg.params?.arguments ?? {}, appUrl, req.signal);
          return reply({ result: { ...text(JSON.stringify(result, null, 2)), structuredContent: result } });
        } catch (e) {
          if (!(e instanceof UserError)) console.error(e);
          return reply({ result: text(e instanceof Error ? e.message : String(e), true) });
        }
      }
      default:
        return reply({ error: { code: -32601, message: `Method not found: ${msg.method}` } });
    }
  }

  private async call(name: string, args: Record<string, any>, appUrl: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    switch (name) {
      case "list_projects":
        return { projects: this.tasks.listProjects().map((p) => ({ id: p.id, name: p.name, path: p.path })) };
      case "list_agents":
        return {
          agents: this.agents.list().map((a) => ({
            id: a.id,
            name: a.name,
            defaults: a.defaults,
            options: (a.options ?? []).map((o) => ({
              id: o.id,
              name: o.name,
              ...(o.type === "select" ? { choices: selectChoices(o).map((c) => c.value), current: o.currentValue } : { type: o.type }),
            })),
          })),
        };
      case "list_threads": {
        const project = args.project ? this.project(String(args.project)).id : undefined;
        const limit = Math.min(100, Math.max(1, Number(args.limit) || 20));
        const threads = this.tasks
          .listTasks(project)
          .filter((t) => !args.status || t.status === args.status)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, limit);
        return { threads: threads.map((t) => this.summary(t, appUrl)) };
      }
      case "start_thread": {
        const project = this.project(String(args.project ?? ""));
        const agent = this.agent(args.agent);
        const task = await this.tasks.createTask({ projectId: project.id, agentId: agent.id, prompt: String(args.prompt ?? ""), config: args.config, baseRef: typeof args.branch === "string" ? args.branch : undefined });
        return this.summary(task, appUrl);
      }
      case "get_thread":
        return this.details(this.tasks.getTask(String(args.thread)), appUrl);
      case "wait_for_thread": {
        const id = String(args.thread);
        const seconds = Math.min(110, Math.max(1, Number(args.timeout_seconds) || 50));
        await this.settled(id, seconds * 1000, signal);
        return this.details(this.tasks.getTask(id), appUrl);
      }
      case "send_message": {
        const id = String(args.thread);
        const text = String(args.text ?? "").trim();
        if (!text) throw new UserError("Write a message");
        const { status } = this.tasks.getTask(id);
        if (status === "merged" || status === "discarded") throw new UserError("This thread is closed");
        void this.tasks.prompt(id, text).catch(() => {});
        return this.summary(this.tasks.getTask(id), appUrl);
      }
    }
    throw new UserError(`Unknown tool ${name}`);
  }

  private project(ref: string) {
    const projects = this.tasks.listProjects();
    const match = projects.find((p) => p.id === ref) ?? projects.find((p) => p.name.toLowerCase() === ref.toLowerCase());
    if (!match) throw new UserError(`No project ${JSON.stringify(ref)}. Projects: ${projects.map((p) => p.name).join(", ") || "none"}`);
    return match;
  }

  private agent(ref: unknown) {
    const agents = this.agents.list();
    if (!agents.length) throw new UserError("No agents are set up in ATAC yet");
    if (ref === undefined || ref === null || ref === "") return agents[0]!;
    const r = String(ref).toLowerCase();
    const match = agents.find((a) => a.id === ref) ?? agents.find((a) => a.name.toLowerCase() === r);
    if (!match) throw new UserError(`No agent ${JSON.stringify(ref)}. Agents: ${agents.map((a) => a.name).join(", ")}`);
    return match;
  }

  private summary(t: Task, appUrl: string) {
    const project = this.tasks.listProjects().find((p) => p.id === t.projectId);
    return {
      id: t.id,
      title: t.title,
      project: project?.name ?? t.projectId,
      agent: t.agentId,
      status: t.status,
      ...(t.queued.length ? { queued_messages: t.queued.length } : {}),
      url: `${appUrl}/t/${t.id}`,
      updated_at: new Date(t.updatedAt).toISOString(),
    };
  }

  private async details(t: Task, appUrl: string) {
    const turn = latestTurn(this.tasks.events(t.id));
    let changes: { file: string; added: number; removed: number }[] | undefined;
    if (t.status !== "merged" && t.status !== "discarded") changes = diffStats(await this.tasks.diff(t.id).catch(() => ""));
    return {
      ...this.summary(t, appUrl),
      ...(turn.prompt !== null ? { last_prompt: turn.prompt } : {}),
      latest_reply: turn.reply,
      ...(turn.error ? { error: turn.error } : {}),
      ...(t.status === "waiting" && turn.secrets
        ? { needs_user: `The agent asks for secrets (${turn.secrets.join(", ")}). The user enters them in ATAC at the url, never in a message.` }
        : t.status === "waiting" && turn.permission
          ? { needs_user: `The agent asks permission for "${turn.permission.title ?? "a tool call"}". The user answers in ATAC at the url.` }
          : {}),
      ...(changes ? { changed_files: changes } : {}),
    };
  }

  private settled(id: string, ms: number, signal: AbortSignal): Promise<void> {
    if (!BUSY.has(this.tasks.getTask(id).status)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        unsubscribe();
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      const unsubscribe = this.tasks.subscribe({ onEvent() {}, onTask: (t) => t.id === id && !BUSY.has(t.status) && done(), onRemove: (r) => r === id && done() });
      signal.addEventListener("abort", done);
    });
  }
}

const text = (value: string, isError = false) => ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });

function diffStats(patch: string) {
  const files: { file: string; added: number; removed: number }[] = [];
  let current: (typeof files)[number] | undefined;
  for (const line of patch.split("\n")) {
    const header = line.match(/^diff --git a\/.* b\/(.*)$/);
    if (header) files.push((current = { file: header[1]!, added: 0, removed: 0 }));
    else if (current && line.startsWith("+") && !line.startsWith("+++")) current.added++;
    else if (current && line.startsWith("-") && !line.startsWith("---")) current.removed++;
  }
  return files;
}
