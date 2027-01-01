import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type McpServer,
  type ContentBlock,
  type PermissionOption,
  type PromptCapabilities,
  type SessionConfigOption,
  type SessionModeState,
  type SessionUpdate,
  type StopReason,
  type ToolCallUpdate,
  type QuotaPool,
} from "@agentclientprotocol/sdk/unstable";
import type { AgentConfig, AgentInfo, AgentPreset, AgentQuota } from "@atac/shared";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { UserError } from "./errors.ts";
import { INLINE_IMAGE_TYPES, type Attachment } from "./uploads.ts";

export type AgentSpec = { id: string; name: string; command: string[] };

function claudeCommand(): string[] {
  try {
    const pkg = Bun.resolveSync("@agentclientprotocol/claude-agent-acp/package.json", import.meta.dir);
    return [process.execPath, join(dirname(pkg), "dist/index.js")];
  } catch {
    return ["npx", "-y", "@agentclientprotocol/claude-agent-acp@0.117.1"];
  }
}

type PresetDef = {
  id: string;
  name: string;
  description: string;
  bin?: string;
  args?: string[];
  npx?: string;
  bundled?: () => string[];
  install: string;
  installLine?: string;
  /** Reinstalls the CLI at its latest version even when it is already present, run in a server terminal. */
  updateLine?: string;
  loginLine?: string;
  /** Signs in when the browser is on another machine, for CLIs whose default sign-in waits for the browser on a localhost callback or opens a browser on the server. */
  remoteLoginLine?: string;
};

/** Falls back to ~/.local when npm's global folder isn't writable because Debian and Ubuntu login shells put ~/.local/bin on PATH. */
const npmInstall = (pkg: string) =>
  `if command -v npm >/dev/null; then ` +
  `atac_prefix="$(npm prefix -g)"; atac_dir="$atac_prefix/lib/node_modules"; while [ ! -e "$atac_dir" ]; do atac_dir="$(dirname "$atac_dir")"; done; ` +
  `[ -w "$atac_dir" ] || atac_prefix="$HOME/.local"; npm install -g --prefix "$atac_prefix" ${pkg} && export PATH="$atac_prefix/bin:$PATH"; ` +
  `elif command -v bun >/dev/null; then bun add -g ${pkg} && export PATH="$HOME/.bun/bin:$PATH"; else echo "Install Node.js to set up this agent"; false; fi`;
const npmInstallUnlessPresent = (bin: string, pkg: string) => `command -v ${bin} >/dev/null || ${npmInstall(pkg)}`;

export function agentBinDirs(): string[] {
  const { NPM_CONFIG_PREFIX, ATAC_HOME } = process.env;
  return [
    join(homedir(), ".local/bin"),
    join(homedir(), ".bun/bin"),
    join(homedir(), ".npm-global/bin"),
    ...(NPM_CONFIG_PREFIX ? [join(NPM_CONFIG_PREFIX, "bin")] : []),
    ...(ATAC_HOME ? [join(ATAC_HOME, "agents/bin")] : []),
  ];
}

const CODEX_ACP = "@agentclientprotocol/codex-acp@2.15.0";

const PRESETS: PresetDef[] = [
  {
    id: "claude",
    name: "Claude Code",
    description: "Anthropic's Claude, with your Claude plan or API key",
    bundled: claudeCommand,
    install: "Run `claude` once on this server to sign in, or set ANTHROPIC_API_KEY.",
    installLine: npmInstallUnlessPresent("claude", "@anthropic-ai/claude-code"),
    loginLine: "claude",
  },
  {
    id: "codex",
    name: "Codex",
    description: "OpenAI's coding agent, with your ChatGPT plan or API key",
    bin: "codex-acp",
    npx: CODEX_ACP,
    install: "Run `codex login` once on this server, or set OPENAI_API_KEY.",
    installLine: `{ ${npmInstallUnlessPresent("codex", "@openai/codex")}; } && { ${npmInstallUnlessPresent("codex-acp", CODEX_ACP)}; }`,
    updateLine: `${npmInstall("@openai/codex@latest")} && ${npmInstall(CODEX_ACP)} && codex --version`,
    loginLine: "codex login",
    remoteLoginLine: "codex login --device-auth",
  },
  {
    id: "grok",
    name: "Grok Build",
    description: "xAI's coding agent, with your SuperGrok or X Premium plan",
    bin: "grok",
    args: ["agent", "stdio"],
    npx: "@xai-official/grok@1.0.112",
    install: "Run `grok` once on this server to sign in.",
    installLine: npmInstallUnlessPresent("grok", "@xai-official/grok@1.0.112"),
    updateLine: `${npmInstall("@xai-official/grok@latest")} && grok --version`,
    loginLine: "grok",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    description: "Google's coding agent, with your Google account or API key",
    bin: "agy",
    args: ["acp"],
    install: "Run `agy login` once on this server to sign in.",
    // Use braces, not a subshell, so the PATH export reaches the `&& agy login` chained after it.
    installLine: 'command -v agy >/dev/null || { curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH"; }',
    updateLine: 'curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH" && agy --version',
    loginLine: "agy login",
    remoteLoginLine: "agy login --no-browser",
  },
  {
    id: "opencode",
    name: "OpenCode",
    description: "Open source agent for any model provider",
    bin: "opencode",
    args: ["acp"],
    install: "Install it from opencode.ai, then run `opencode auth login`.",
    installLine: npmInstallUnlessPresent("opencode", "opencode-ai"),
    updateLine: `${npmInstall("opencode-ai@latest")} && opencode --version`,
    loginLine: "opencode auth login",
  },
];

const setupLine = (def: PresetDef, remote = false) => {
  const login = (remote && def.remoteLoginLine) || def.loginLine;
  return def.installLine && login ? `${def.installLine} && ${login}` : null;
};

export function presetInstallLine(id: string): string {
  const def = PRESETS.find((p) => p.id === id);
  if (!def) throw new UserError(`Unknown agent ${id}. Choose from: ${PRESETS.map((p) => p.id).join(", ")}`);
  return def.installLine ?? "true";
}

function resolvePreset(def: PresetDef): { command: string[] | null; installed: boolean } {
  if (def.bundled) return { command: def.bundled(), installed: true };
  const bin = def.bin && (Bun.which(def.bin) ? def.bin : Bun.which(def.bin, { PATH: agentBinDirs().join(":") }));
  if (bin) return { command: [bin, ...(def.args ?? [])], installed: true };
  if (def.npx) return { command: ["npx", "-y", def.npx, ...(def.args ?? [])], installed: false };
  return { command: null, installed: false };
}

export function splitCommand(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
}

export function agentsFromEnv(): AgentSpec[] {
  return process.env.ATAC_AGENTS ? (JSON.parse(process.env.ATAC_AGENTS) as AgentSpec[]) : [];
}

type AgentRow = { id: string; name: string; preset: string | null; command: string | null; defaults: string; options: string | null; created_at: number };

export class AgentStore {
  private listeners = new Set<() => void>();

  constructor(
    private db: Database,
    private probeDir: string,
    seeds: AgentSpec[] = [],
  ) {
    if (!db.query("SELECT 1 FROM agents LIMIT 1").get()) this.insert("claude", "Claude Code", "claude", null);
    for (const s of seeds)
      db.run(
        "INSERT INTO agents (id, name, preset, command, defaults, created_at) VALUES (?, ?, NULL, ?, '{}', ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, command = excluded.command",
        [s.id, s.name, JSON.stringify(s.command), Date.now()],
      );
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  presets(): AgentPreset[] {
    return PRESETS.map((def) => ({ id: def.id, name: def.name, description: def.description, install: def.install, setup: setupLine(def), update: def.updateLine ?? null, ...resolvePreset(def) }));
  }

  list(): AgentInfo[] {
    return this.db.query<AgentRow, []>("SELECT * FROM agents ORDER BY created_at, id").all().map((r) => ({ ...toInfo(r), quota: this.quota(r.id) }));
  }

  get(id: string): AgentInfo {
    const row = this.db.query<AgentRow, [string]>("SELECT * FROM agents WHERE id = ?").get(id);
    if (!row) throw new UserError("Unknown agent");
    return { ...toInfo(row), quota: this.quota(id) };
  }

  private quota(id: string): AgentQuota | null {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(`agent_quota:${id}`);
    return row ? (JSON.parse(row.value) as AgentQuota) : null;
  }

  reportQuota(id: string, pools: QuotaPool[]) {
    const before = this.quota(id);
    const quota: AgentQuota = { pools, reportedAt: Date.now() };
    this.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [`agent_quota:${id}`, JSON.stringify(quota)]);
    if (JSON.stringify(before?.pools) !== JSON.stringify(pools)) this.changed();
  }

  spec(id: string): AgentSpec {
    const agent = this.get(id);
    if (!agent.command) {
      const def = PRESETS.find((p) => p.id === agent.preset);
      if (agent.preset && !def) throw new UserError(`ATAC no longer supports ${agent.name}. Remove it under Settings, Models.`);
      throw new UserError(`${agent.name} is not installed on this server. ${def?.install ?? ""}`.trim());
    }
    return { id, name: agent.name, command: agent.command };
  }

  setupCommand(id: string, remote: boolean): string {
    const def = PRESETS.find((p) => p.id === this.get(id).preset);
    const line = def && setupLine(def, remote);
    if (!line) throw new UserError("Set this agent up from a terminal on the server");
    return line;
  }

  updateCommand(id: string): string {
    const line = PRESETS.find((p) => p.id === this.get(id).preset)?.updateLine;
    if (!line) throw new UserError("Update this agent from a terminal on the server");
    return line;
  }

  /** Tells clients to read the agents again, since a setup may have put a CLI on PATH. */
  refresh() {
    this.changed();
  }

  add(input: { preset?: string; name?: string; command?: string }): AgentInfo {
    const def = input.preset ? PRESETS.find((p) => p.id === input.preset) : undefined;
    if (input.preset && !def) throw new UserError("Unknown preset");
    const name = input.name?.trim() || def?.name;
    const command = input.command?.trim() ? splitCommand(input.command) : null;
    if (!name) throw new UserError("Name the agent");
    if (!def && !command) throw new UserError("Enter the command that starts the agent");
    const base = def?.id ?? (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent");
    let id = base;
    for (let n = 2; this.db.query("SELECT 1 FROM agents WHERE id = ?").get(id); n++) id = `${base}-${n}`;
    this.insert(id, name, def?.id ?? null, command);
    this.changed();
    return this.get(id);
  }

  private insert(id: string, name: string, preset: string | null, command: string[] | null) {
    this.db.run("INSERT INTO agents (id, name, preset, command, defaults, created_at) VALUES (?, ?, ?, ?, '{}', ?)", [
      id,
      name,
      preset,
      command && JSON.stringify(command),
      Date.now(),
    ]);
  }

  update(id: string, input: { name?: string; command?: string; defaults?: AgentConfig }): AgentInfo {
    const agent = this.get(id);
    if (input.name !== undefined) {
      if (!input.name.trim()) throw new UserError("Name the agent");
      this.db.run("UPDATE agents SET name = ? WHERE id = ?", [input.name.trim(), id]);
    }
    if (input.command !== undefined) {
      const command = input.command.trim() ? splitCommand(input.command) : null;
      if (!command && !agent.preset) throw new UserError("Enter the command that starts the agent");
      this.db.run("UPDATE agents SET command = ?, options = NULL WHERE id = ?", [command && JSON.stringify(command), id]);
    }
    if (input.defaults !== undefined) this.db.run("UPDATE agents SET defaults = ? WHERE id = ?", [JSON.stringify(parseConfig(input.defaults)), id]);
    this.changed();
    return this.get(id);
  }

  remove(id: string) {
    const busy = this.db.query("SELECT 1 FROM tasks WHERE agent_id = ? AND status IN ('running', 'waiting')").get(id);
    if (busy) throw new UserError("Stop the tasks this agent is working on first");
    this.db.run("DELETE FROM agents WHERE id = ?", [id]);
    this.changed();
  }

  setOptions(id: string, options: SessionConfigOption[]) {
    this.db.run("UPDATE agents SET options = ? WHERE id = ?", [JSON.stringify(options), id]);
    this.changed();
  }

  async probe(id: string): Promise<AgentInfo> {
    const spec = this.spec(id);
    mkdirSync(this.probeDir, { recursive: true });
    const cwd = mkdtempSync(join(this.probeDir, `${id}-`));
    let timedOut = false;
    let timer: Timer | undefined;
    const starting = AgentProcess.start(spec, cwd, { onUpdate() {}, onQuota: (pools) => this.reportQuota(id, pools), onPermission: async () => null, onExit() {} });
    starting.then((a) => timedOut && a.kill(), () => {});
    try {
      const agent = await Promise.race([
        starting,
        new Promise<never>((_, reject) => (timer = setTimeout(() => ((timedOut = true), reject(new Error("it did not answer within 2 minutes"))), 120_000))),
      ]);
      await Promise.race([agent.quotaRead, Bun.sleep(5000)]);
      agent.kill();
      this.setOptions(id, agent.configOptions);
    } catch (e) {
      throw new UserError(`${spec.name} did not start: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
      rmSync(cwd, { recursive: true, force: true });
    }
    return this.get(id);
  }
}

function toInfo(r: AgentRow): Omit<AgentInfo, "quota"> {
  const def = PRESETS.find((p) => p.id === r.preset);
  return {
    id: r.id,
    name: r.name,
    preset: r.preset,
    command: r.command ? (JSON.parse(r.command) as string[]) : def ? resolvePreset(def).command : null,
    customCommand: !!r.command,
    defaults: JSON.parse(r.defaults) as AgentConfig,
    options: r.options ? (JSON.parse(r.options) as SessionConfigOption[]) : null,
  };
}

export function parseConfig(value: unknown): AgentConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new UserError("Config must be an object");
  const out: AgentConfig = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "string" || typeof v === "boolean") out[k] = v;
  return out;
}

export type AgentHandlers = {
  onUpdate(update: SessionUpdate): void;
  onQuota(pools: QuotaPool[]): void;
  onAgentChangedConfig?(changed: SessionConfigOption[]): void;
  onPermission(toolCall: ToolCallUpdate, options: PermissionOption[], signal: AbortSignal): Promise<string | null>;
  onExit(message: string): void;
};

const LEGACY_MODE_ID = "mode";

export class AgentProcess {
  private replaying = false;
  private options: SessionConfigOption[] = [];
  private modes: SessionModeState | null = null;
  promptCapabilities: PromptCapabilities = {};

  private constructor(
    private proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    private conn: ClientConnection,
    readonly sessionId: string,
    readonly resumed: boolean,
  ) {}

  get configOptions(): SessionConfigOption[] {
    const mode = this.legacyModeOption();
    return mode ? [...this.options, mode] : this.options;
  }

  private legacyModeOption(): SessionConfigOption | null {
    if (!this.modes || this.options.some((o) => o.category === "mode" || o.id === LEGACY_MODE_ID)) return null;
    return {
      id: LEGACY_MODE_ID,
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: this.modes.currentModeId,
      options: this.modes.availableModes.map((m) => ({ value: m.id, name: m.name, description: m.description })),
    };
  }

  private usesLegacyModes(configId: string) {
    return configId === LEGACY_MODE_ID && !this.options.some((o) => o.id === LEGACY_MODE_ID);
  }

  private applyAgentReport(handlers: AgentHandlers, change: () => void) {
    const before = new Map(this.configOptions.map((o) => [o.id, o.currentValue]));
    change();
    if (this.replaying) return;
    const changed = this.configOptions.filter((o) => before.has(o.id) && before.get(o.id) !== o.currentValue);
    if (changed.length) handlers.onAgentChangedConfig?.(changed);
  }

  static async start(
    spec: AgentSpec,
    cwd: string,
    handlers: AgentHandlers,
    resumeSessionId?: string | null,
    mcpServers: McpServer[] = [],
    /** Extra environment for the agent, such as GH_TOKEN. */
    env: Record<string, string> = {},
  ): Promise<AgentProcess> {
    const proc = Bun.spawn(spec.command, { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
    let stderrTail = "";
    (async () => {
      for await (const chunk of proc.stderr) stderrTail = (stderrTail + new TextDecoder().decode(chunk)).slice(-2000);
    })();

    const stdin = new WritableStream<Uint8Array>({
      write(chunk) {
        proc.stdin.write(chunk);
        proc.stdin.flush();
      },
      close() {
        proc.stdin.end();
      },
    });

    let self: AgentProcess | undefined;
    const app = client({ name: "atac" })
      .onNotification("session/update", ({ params }) => {
        const update = params.update;
        if (update.sessionUpdate === "config_option_update" && self) self.applyAgentReport(handlers, () => (self!.options = update.configOptions));
        if (update.sessionUpdate === "current_mode_update" && self?.modes) self.applyAgentReport(handlers, () => (self!.modes = { ...self!.modes!, currentModeId: update.currentModeId }));
        if (!self?.replaying) handlers.onUpdate(params.update);
      })
      .onNotification("quota/status_update", ({ params }) => handlers.onQuota(params.pools))
      .onRequest("session/request_permission", async ({ params, signal }) => {
        const optionId = await handlers.onPermission(params.toolCall, params.options, signal);
        return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
      });
    const conn = app.connect(ndJsonStream(stdin, proc.stdout));
    proc.exited.then((code) => {
      conn.close();
      handlers.onExit(`Agent exited with code ${code}${stderrTail ? `: ${stderrTail.trim().split("\n").slice(-3).join(" ")}` : ""}`);
    });

    try {
      const init = await conn.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "atac", version: "0.1.0" },
      });
      if (resumeSessionId && init.agentCapabilities?.loadSession) {
        // session/load replays history as updates; the event log already holds them.
        self = new AgentProcess(proc, conn, resumeSessionId, true);
        self.replaying = true;
        const loaded = await conn.agent.request("session/load", { sessionId: resumeSessionId, cwd, mcpServers });
        self.options = loaded.configOptions ?? self.options;
        self.modes = loaded.modes ?? self.modes;
        self.promptCapabilities = init.agentCapabilities?.promptCapabilities ?? {};
        self.replaying = false;
        if (init.agentCapabilities?.quota) self.readQuota(handlers);
        return self;
      }
      const created = await conn.agent.request("session/new", { cwd, mcpServers });
      self = new AgentProcess(proc, conn, created.sessionId, false);
      self.options = created.configOptions ?? [];
      self.modes = created.modes ?? null;
      self.promptCapabilities = init.agentCapabilities?.promptCapabilities ?? {};
      if (init.agentCapabilities?.quota) self.readQuota(handlers);
      return self;
    } catch (error) {
      proc.kill();
      const detail = stderrTail.trim() ? `\n${stderrTail.trim()}` : "";
      throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`);
    }
  }

  quotaRead: Promise<void> = Promise.resolve();

  /** Agents push quota changes but never replay them, so a new connection asks once. Some read it through the live session. */
  private readQuota(handlers: AgentHandlers) {
    this.quotaRead = this.conn.agent.request("quota/status", {}).then(
      (res) => handlers.onQuota(res.pools),
      () => {},
    );
  }

  async setConfig(configId: string, value: string | boolean) {
    if (this.usesLegacyModes(configId) && this.modes) {
      await this.conn.agent.request("session/set_mode", { sessionId: this.sessionId, modeId: String(value) });
      this.modes = { ...this.modes, currentModeId: String(value) };
      return;
    }
    const res = await this.conn.agent.request(
      "session/set_config_option",
      typeof value === "boolean" ? { sessionId: this.sessionId, configId, type: "boolean", value } : { sessionId: this.sessionId, configId, value },
    );
    this.options = res.configOptions;
  }

  private briefed = false;

  async prompt(text: string, files: Attachment[] = [], brief?: string): Promise<StopReason> {
    const blocks = await promptBlocks(text, files, this.promptCapabilities);
    if (brief && !this.briefed && !this.resumed) blocks.unshift({ type: "text", text: brief });
    this.briefed = true;
    const res = await this.conn.agent.request("session/prompt", { sessionId: this.sessionId, prompt: blocks });
    return res.stopReason;
  }

  cancel() {
    void this.conn.agent.notify("session/cancel", { sessionId: this.sessionId });
  }

  kill() {
    this.conn.close();
    this.proc.kill();
  }
}

export async function promptBlocks(text: string, files: Attachment[], caps: PromptCapabilities): Promise<ContentBlock[]> {
  if (!files.length) return [{ type: "text", text }];
  const list = files.map((f) => `- ${f.path}`).join("\n");
  const blocks: ContentBlock[] = [{ type: "text", text: `${text ? `${text}\n\n` : ""}Attached files:\n${list}` }];
  if (caps.image)
    for (const f of files)
      if (INLINE_IMAGE_TYPES.includes(f.type))
        blocks.push({ type: "image", mimeType: f.type, data: Buffer.from(await Bun.file(f.path).arrayBuffer()).toString("base64"), uri: pathToFileURL(f.path).href });
  for (const f of files) blocks.push({ type: "resource_link", uri: pathToFileURL(f.path).href, name: f.name, mimeType: f.type, size: f.size });
  return blocks;
}
