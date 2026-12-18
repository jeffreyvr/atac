import type { Preview, PreviewSharing, TaskEventData } from "@atac/shared";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { SESSION_COOKIE } from "./auth.ts";
import { type Job, JobList, streamed } from "./preview-jobs.ts";
import type { PreviewShares } from "./preview-shares.ts";

const COMPOSE_FILES = [".atac/compose.yaml", ".atac/compose.yml", "compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const HEALTH_TIMEOUT_MS = 180_000;
const CONTAINER_CHECK_EVERY = 3;
const LOG_LIMIT = 40_000;
/** The end of a test run's output that the chat shows; the agent and logs keep more. */
const TEST_OUTPUT_IN_CHAT = 8_000;

export class PreviewError extends Error {}

export type TestConfig = { service: string; command: string; isolated: boolean; setup: string | null; environment: Record<string, string> };

/** Requests under `prefix` go to `port` of `service` instead of the preview's own service, without the prefix. */
export type PreviewRoute = { prefix: string; service: string; port: number };

export type PreviewConfig = {
  file: string;
  service: string;
  port: number;
  setup: string | null;
  health: string;
  services: string[];
  servicesWithOwnMemoryLimit: string[];
  shareEnvironment: Record<string, string>;
  routes: PreviewRoute[];
  test: TestConfig | null;
};

function environment(raw: unknown, rel: string, key: string): Record<string, string> {
  const env = raw ?? {};
  if (typeof env !== "object" || Array.isArray(env) || Object.values(env).some((v) => v !== null && typeof v === "object"))
    throw new PreviewError(`${rel}: ${key} must map variable names to values, such as APP_DEBUG: "false"`);
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === null ? "" : String(v)]));
}

function routes(raw: unknown, rel: string, services: string[]): PreviewRoute[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== "object" || Array.isArray(raw)) throw new PreviewError(`${rel}: x-atac.preview.routes must map path prefixes to service:port, such as /storage: s3:9000`);
  return Object.entries(raw)
    .map(([prefix, target]) => {
      const m = String(target).match(/^([\w.-]+):(\d+)$/);
      if (!/^\/[\w.~%!$&'()*+,;=:@/-]*[^/]$/.test(prefix) || prefix.startsWith("/__atac") || !m || !services.includes(m[1]!) || !(Number(m[2]) > 0))
        throw new PreviewError(
          `${rel}: x-atac.preview.routes needs a path prefix such as /storage, without a trailing slash, mapped to service:port with one of ${services.join(", ")}`,
        );
      return { prefix, service: m[1]!, port: Number(m[2]) };
    })
    .sort((a, b) => b.prefix.length - a.prefix.length);
}

export function readPreviewConfig(dir: string): PreviewConfig | null {
  for (const rel of COMPOSE_FILES) {
    const file = join(dir, rel);
    if (!existsSync(file)) continue;
    let doc: any;
    try {
      doc = Bun.YAML.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new PreviewError(`${rel} is not valid YAML: ${e instanceof Error ? e.message : e}`);
    }
    const p = doc?.["x-atac"]?.preview;
    if (!p) continue;
    const services = Object.keys(doc.services ?? {});
    if (!services.includes(p.service) || !(Number(p.port) > 0))
      throw new PreviewError(`${rel}: x-atac.preview needs \`service\` (one of ${services.join(", ") || "no services"}) and its container \`port\``);
    const setup = p.setup ? String(p.setup) : null;
    const t = doc["x-atac"].test;
    let test: TestConfig | null = null;
    if (t) {
      const service = t.service === undefined ? p.service : t.service;
      if (!services.includes(service) || typeof t.command !== "string" || !t.command.trim())
        throw new PreviewError(`${rel}: x-atac.test needs a \`command\`, and its \`service\` must be one of ${services.join(", ")}`);
      test = {
        service,
        command: t.command.trim(),
        isolated: t.isolated !== false,
        setup: t.setup === false ? null : t.setup ? String(t.setup) : setup,
        environment: environment(t.environment, rel, "x-atac.test.environment"),
      };
    }
    const servicesWithOwnMemoryLimit = services.filter((name) => {
      const service = doc.services[name];
      return service?.mem_limit != null || service?.deploy?.resources?.limits?.memory != null;
    });
    return {
      file,
      service: p.service,
      port: Number(p.port),
      setup,
      health: String(p.health ?? "/"),
      services,
      servicesWithOwnMemoryLimit,
      shareEnvironment: environment(p.share?.environment, rel, "x-atac.preview.share.environment"),
      routes: routes(p.routes, rel, services),
      test,
    };
  }
  return null;
}

const MIB = 1024 * 1024;
const MEMORY_VALUE = /^\d+(\.\d+)?[bkmg]?$/i;

export function previewMemoryLimit(setting: string | undefined, totalBytes: number): string | null {
  const value = setting?.trim().toLowerCase();
  if (value === "off" || value === "none" || value === "0") return null;
  if (value && MEMORY_VALUE.test(value)) return value;
  if (value) console.warn(`Ignoring ATAC_PREVIEW_MEMORY=${setting}: use a size such as 1g or 512m, or off`);
  return `${Math.round(Math.min(2048, Math.max(512, totalBytes / MIB / 4)))}m`;
}

export function previewIdleMs(setting: string | undefined): number | null {
  const minutes = setting?.trim() ? Number(setting) : 30;
  if (!Number.isFinite(minutes) || minutes < 0) return 30 * 60_000;
  return minutes === 0 ? null : minutes * 60_000;
}

export function isIdle(s: { status: string; proxiedSockets: number; lastActive: number }, agentRunning: boolean, now: number, idleMs: number | null): boolean {
  return idleMs !== null && s.status === "running" && !agentRunning && s.proxiedSockets === 0 && now - s.lastActive >= idleMs;
}

/**
 * The override ATAC adds to the project's Compose file. Only secret names go in it; Compose reads each value from its own
 * environment. `publish` lists the container ports to publish on loopback for each service; every other port is dropped.
 */
export function overrideYaml(
  services: string[],
  publish: Map<string, number[]>,
  environment: Record<string, string>,
  secretNames: string[],
  memory: { limit: string | null; servicesWithOwnMemoryLimit: string[] } = { limit: null, servicesWithOwnMemoryLimit: [] },
): string {
  const envLines = [
    ...secretNames.map((k) => `      ${k}: ${JSON.stringify(`\${${k}}`)}`),
    ...Object.entries(environment).map(([k, v]) => `      ${JSON.stringify(k)}: ${JSON.stringify(v)}`),
  ];
  const lines = ["services:"];
  for (const name of services) {
    lines.push(`  ${JSON.stringify(name)}:`, "    container_name: !reset null");
    const ports = publish.get(name) ?? [];
    if (ports.length) lines.push("    ports: !override", ...ports.map((port) => `      - ${JSON.stringify(`127.0.0.1::${port}`)}`));
    else lines.push("    ports: !reset []");
    if (memory.limit && !memory.servicesWithOwnMemoryLimit.includes(name)) lines.push(`    mem_limit: ${JSON.stringify(memory.limit)}`);
    if (envLines.length) lines.push("    environment:", ...envLines);
  }
  return lines.join("\n") + "\n";
}

type State = {
  status: "stopped" | "starting" | "running" | "error";
  url: string | null;
  error: string | null;
  hostPort: number | null;
  proxyPort: number | null;
  /** Host ports for x-atac.preview.routes, longest prefix first. */
  routes?: { prefix: string; hostPort: number }[];
  setupDone: boolean;
  log: string;
  booting?: Promise<void>;
  bootedWithShareEnvironment?: boolean;
  lastActive: number;
  proxiedSockets: number;
};

type Saved = Pick<State, "status" | "url" | "hostPort" | "proxyPort" | "routes" | "setupDone">;

const project = (taskId: string) => `atac-${taskId}`;
/** Isolated test runs get a Compose project of their own, so they never share containers or volumes with the preview. */
const testProject = (taskId: string) => `atac-${taskId}-test`;
const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
const isLoopback = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host);

async function run(cmd: string[], cwd?: string, env?: Record<string, string>): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(cmd, { cwd, env: env && { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out: out + err };
}

function page(status: number, title: string, body: string) {
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font:15px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#0a0a0a;color:#e5e5e5">
<div style="max-width:28rem;padding:1.5rem;text-align:center"><h1 style="font-size:18px">${title}</h1><p style="color:#a1a1a1">${body}</p></div>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

/** Replaces secret values in output with their names, longest first so a value inside another stays hidden too. */
export function redact(text: string, secrets: Record<string, string>): string {
  const entries = Object.entries(secrets).filter(([, v]) => v.length >= 4).sort(([, a], [, b]) => b.length - a.length);
  for (const [name, value] of entries) text = text.replaceAll(value, `[${name}]`);
  return text;
}

/** A browser's WebSocket into a preview, joined to the socket the proxy opened to the app. */
export type PreviewWsData = { kind: "preview"; upstream: WebSocket; early: (string | ArrayBuffer)[]; closed: boolean; release?: () => void };

/** What `proxy` needs from the server that received the request, to hand a WebSocket request over. */
type Upgrader = {
  upgrade(req: Request, options: { data: PreviewWsData; headers?: Record<string, string> }): boolean;
  requestIP(req: Request): { address: string } | null;
};

const SHARE_PATH = "/__atac/share/";
const SHARE_COOKIE_PREFIX = "share.";
const isLocalHost = (host: string) => /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])(:\d+)?$/i.test(host);
const FRAME_SCRIPT_PATH = "/__atac/frame.js";

/**
 * Back and forward run only when the Navigation API reports an entry to go to. In an iframe with no entry of its own,
 * history.back() navigates ATAC's page instead.
 */
const FRAME_SCRIPT = `(() => {
  if (window.parent === window || window.__atacPreview) return;
  window.__atacPreview = true;
  const nav = window.navigation;
  const report = () => window.parent.postMessage({ atacPreview: "location", href: location.href, canGoBack: !!nav?.canGoBack, canGoForward: !!nav?.canGoForward }, "*");
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) { const r = original.apply(this, args); report(); return r; };
  }
  addEventListener("popstate", report);
  addEventListener("hashchange", report);
  nav?.addEventListener("currententrychange", report);
  addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const cmd = e.data?.atacPreview;
    if (cmd === "back" && nav?.canGoBack) history.back();
    else if (cmd === "forward" && nav?.canGoForward) history.forward();
    else if (cmd === "reload") location.reload();
  });
  report();
})();
`;

/** Inserts the script after any doctype, so the page keeps its rendering mode. */
export function injectFrameScript(html: string): string {
  const tag = `<script src="${FRAME_SCRIPT_PATH}"></script>`;
  const at = /<head\b[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  return at ? html.slice(0, at.index + at[0].length) + tag + html.slice(at.index + at[0].length) : tag + html;
}

const isPreviewTabPage = (req: Request, res: Response, headers: Headers) =>
  req.headers.get("sec-fetch-dest") === "iframe" && !!headers.get("content-type")?.startsWith("text/html") && res.status !== 204 && res.status !== 304;

const LOCAL_PROXY_PEER = { upgrade: () => false, requestIP: () => ({ address: "127.0.0.1" }) };
const LOOPBACK_IP = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;
const firstValue = (v: string | null) => v?.split(",")[0]?.trim() || null;

export function publicOrigin(req: Request, peer: string | undefined, httpsOrigin: boolean): { proto: string; host: string; port: string } {
  const url = new URL(req.url);
  const trusted = !!peer && LOOPBACK_IP.test(peer);
  const forwarded = (name: string) => (trusted ? firstValue(req.headers.get(name)) : null);
  const host = forwarded("x-forwarded-host") ?? url.host;
  const proto =
    forwarded("x-forwarded-proto")?.toLowerCase() ??
    (trusted && httpsOrigin && !isLocalHost(host) ? "https" : url.protocol.slice(0, -1));
  const port = forwarded("x-forwarded-port") ?? (new URL(`${proto}://${host}`).port || (proto === "https" ? "443" : "80"));
  return { proto, host, port };
}

const UPSTREAM_CONNECT_MS = 10_000;
/** Headers the proxy's own WebSocket handshake sets: forwarding the browser's would break it. */
const HANDSHAKE_HEADERS = /^(host|connection|upgrade|content-length|sec-websocket-.*)$/i;
/** Close codes a server may send; the rest (1005, 1006, 1015) only describe what happened on the other side. */
const sendableCode = (code: number) => (code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000);

export const previewSocket = {
  open(ws: ServerWebSocket<PreviewWsData>) {
    const { upstream } = ws.data;
    for (const m of ws.data.early) ws.send(m);
    ws.data.early = [];
    if (ws.data.closed) return ws.close();
    upstream.onmessage = (e) => ws.send(e.data as string | ArrayBuffer);
    upstream.onclose = (e) => ws.close(sendableCode(e.code), e.reason);
  },
  message(ws: ServerWebSocket<PreviewWsData>, message: string | Buffer) {
    if (ws.data.upstream.readyState === WebSocket.OPEN) ws.data.upstream.send(message);
  },
  close(ws: ServerWebSocket<PreviewWsData>, code: number, reason: string) {
    ws.data.release?.();
    ws.data.release = undefined;
    ws.data.upstream.close(sendableCode(code), reason);
  },
} satisfies WebSocketHandler<PreviewWsData>;

/** Opens the app's end of a proxied WebSocket, so the browser's handshake can answer with the subprotocol the app chose. */
function connectUpstream(url: string, headers: Headers, protocols: string[]): Promise<PreviewWsData | null> {
  const forwarded: Record<string, string> = {};
  headers.forEach((value, name) => !HANDSHAKE_HEADERS.test(name) && (forwarded[name] = value));
  const options: Bun.WebSocketOptions = { headers: forwarded, protocols };
  // The DOM typings' constructor shadows Bun's, which also takes headers.
  const upstream = new WebSocket(url, options as unknown as string[]);
  upstream.binaryType = "arraybuffer";
  const data: PreviewWsData = { kind: "preview", upstream, early: [], closed: false };
  // The app may speak first, before the browser's side is open.
  upstream.onmessage = (e) => data.early.push(e.data as string | ArrayBuffer);
  return new Promise((resolve) => {
    const timer = setTimeout(() => (upstream.close(), resolve(null)), UPSTREAM_CONNECT_MS);
    upstream.onopen = () => {
      clearTimeout(timer);
      upstream.onclose = () => (data.closed = true);
      resolve(data);
    };
    upstream.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
  });
}

function composeVars(url: string | null): Record<string, string> {
  return {
    ATAC_UID: String(process.getuid?.() ?? 1000),
    ATAC_GID: String(process.getgid?.() ?? 1000),
    ...(url && { ATAC_PREVIEW_URL: url }),
  };
}

function hostPattern(domain: string | undefined): RegExp {
  const suffix = ["atac.localhost", "localhost", domain].filter(Boolean).map((d) => d!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^([a-f0-9]{12})\\.(?:${suffix.join("|")})(?::\\d+)?$`, "i");
}

export class PreviewManager {
  private states = new Map<string, State>();
  private jobs = new JobList();
  private tokens = new Map<string, string>();
  private codes = new Map<string, { taskId: string; expiresAt: number }>();
  private listeners = new Map<string, Server<PreviewWsData>>();
  private docker: Promise<string | null> | null = null;
  private hostPattern: RegExp;
  private domain: string | undefined;
  private memory = previewMemoryLimit(process.env.ATAC_PREVIEW_MEMORY, totalmem());
  private idleMs = previewIdleMs(process.env.ATAC_PREVIEW_IDLE_MINUTES);
  private sweeper: Timer;

  setDomain(domain: string) {
    this.domain = domain;
    this.hostPattern = hostPattern(domain);
  }

  constructor(
    private dataDir: string,
    private opts: {
      domain?: string;
      host: string;
      httpsOrigin?: boolean;
      worktreeOf(taskId: string): string | null;
      secretsOf(taskId: string): Promise<Record<string, string>>;
      shares: PreviewShares;
      agentRunning?(taskId: string): boolean;
      onTestRun?(taskId: string, run: Omit<Extract<TaskEventData, { type: "test_run" }>, "type">): void;
    },
  ) {
    this.domain = opts.domain;
    this.hostPattern = hostPattern(this.domain);
    mkdirSync(join(dataDir, "previews"), { recursive: true });
    for (const id of readdirSync(join(dataDir, "previews"))) void this.reattach(id);
    this.sweeper = setInterval(() => this.stopIdle(), 60_000);
    this.sweeper.unref();
  }

  private memoryOf(config: PreviewConfig) {
    return { limit: this.memory, servicesWithOwnMemoryLimit: config.servicesWithOwnMemoryLimit };
  }

  private touch(taskId: string) {
    const s = this.states.get(taskId);
    if (s) s.lastActive = Date.now();
  }

  private stopIdle() {
    const now = Date.now();
    for (const [taskId, s] of this.states) {
      if (!isIdle(s, !!this.opts.agentRunning?.(taskId), now, this.idleMs)) continue;
      this.appendLog(s, `\nStopped after ${Math.round(this.idleMs! / 60_000)} minutes without visits. Start it again from the Preview tab.\n`);
      void this.stop(taskId).catch(() => {});
    }
  }

  internalTarget(taskId: string): { local: string; container: { network: string; url: string } | null } | null {
    const s = this.states.get(taskId);
    if (s?.status !== "running" || !s.hostPort) return null;
    s.lastActive = Date.now();
    const worktree = this.opts.worktreeOf(taskId);
    let config: PreviewConfig | null = null;
    try {
      config = worktree ? readPreviewConfig(worktree) : null;
    } catch {}
    return {
      local: `http://127.0.0.1:${s.hostPort}`,
      container: config ? { network: `${project(taskId)}_default`, url: `http://${config.service}:${config.port}` } : null,
    };
  }

  serverPort = 0;

  matchHost(host: string | null): string | null {
    return host?.match(this.hostPattern)?.[1]?.toLowerCase() ?? null;
  }

  checkDocker(): Promise<string | null> {
    if (this.docker && Date.now() < this.dockerCheckedAt + 10_000) return this.docker;
    this.dockerCheckedAt = Date.now();
    this.docker = (async () => {
      const compose = await run(["docker", "compose", "version"]).catch(() => null);
      if (!compose) return "Docker isn't installed on the ATAC host.";
      if (compose.code !== 0) return "Docker Compose isn't installed on the ATAC host.";
      const info = await run(["docker", "info", "--format", "{{.ServerVersion}}"]);
      return info.code === 0 ? null : "Docker is installed but not running on the ATAC host.";
    })();
    return this.docker;
  }
  private dockerCheckedAt = 0;

  private dir(taskId: string) {
    return join(this.dataDir, "previews", taskId);
  }

  private save(taskId: string, s: State) {
    mkdirSync(this.dir(taskId), { recursive: true });
    const saved: Saved = { status: s.status === "starting" ? "stopped" : s.status === "error" ? "stopped" : s.status, url: s.url, hostPort: s.hostPort, proxyPort: s.proxyPort, routes: s.routes, setupDone: s.setupDone };
    writeFileSync(join(this.dir(taskId), "state.json"), JSON.stringify(saved));
  }

  private appendLog(s: State, text: string) {
    s.log = (s.log + text).slice(-LOG_LIMIT);
  }

  private async reattach(taskId: string) {
    try {
      const saved = JSON.parse(readFileSync(join(this.dir(taskId), "state.json"), "utf8")) as Saved;
      const s: State = { ...saved, status: "stopped", error: null, log: "", lastActive: Date.now(), proxiedSockets: 0 };
      this.states.set(taskId, s);
      if (saved.status !== "running") return;
      const ps = await run(["docker", "compose", "-p", project(taskId), "ps", "--status", "running", "-q"]);
      if (ps.code === 0 && ps.out.trim()) {
        if (s.proxyPort) this.listen(taskId, s.proxyPort);
        s.status = "running";
      }
    } catch {}
  }

  async get(taskId: string): Promise<Preview> {
    const dockerError = await this.checkDocker();
    if (dockerError) return { status: "unavailable", url: null, error: dockerError, tests: null };
    const s = this.states.get(taskId);
    const worktree = this.opts.worktreeOf(taskId);
    let config: PreviewConfig | null = null;
    try {
      config = worktree ? readPreviewConfig(worktree) : null;
    } catch (e) {
      if (!s || s.status === "stopped") return { status: "error", url: null, error: (e as Error).message, tests: null };
    }
    const tests = config?.test ? { command: config.test.command, isolated: config.test.isolated, running: !!this.jobs.running(taskId, "test") } : null;
    if (s && s.status !== "stopped") return { status: s.status, url: s.url, error: s.error, tests };
    return config ? { status: "stopped", url: s?.url ?? null, error: null, tests } : { status: "unconfigured", url: null, error: null, tests: null };
  }

  lastUserOrigin: URL | null = null;

  async start(taskId: string, origin: URL): Promise<Preview> {
    this.lastUserOrigin = origin;
    return this.startFrom(taskId, origin);
  }

  startForAgent(taskId: string, fallback: URL): Promise<Preview> {
    return this.startFrom(taskId, this.lastUserOrigin ?? fallback);
  }

  private async startFrom(taskId: string, origin: URL): Promise<Preview> {
    const dockerError = await this.checkDocker();
    if (dockerError) throw new PreviewError(dockerError);
    const worktree = this.opts.worktreeOf(taskId);
    if (!worktree) throw new PreviewError("This task is closed");
    const config = readPreviewConfig(worktree);
    if (!config) throw new PreviewError("No Compose file in this task has an x-atac.preview block");

    const s: State = this.states.get(taskId) ?? { status: "stopped", url: null, error: null, hostPort: null, proxyPort: null, setupDone: false, log: "", lastActive: 0, proxiedSockets: 0 };
    this.states.set(taskId, s);
    s.lastActive = Date.now();
    if (s.status === "starting" || s.status === "running") return this.get(taskId);

    s.url = this.urlFor(taskId, origin, s);
    s.status = "starting";
    s.error = null;
    s.log = "";
    s.booting = this.boot(taskId, worktree, config, s).catch((e) => {
      s.status = "error";
      s.error = e instanceof Error ? e.message : String(e);
      this.appendLog(s, `\n${s.error}\n`);
      this.save(taskId, s);
    });
    return this.get(taskId);
  }

  async restartForAgent(taskId: string, fallback: URL): Promise<Preview> {
    await this.stop(taskId);
    return this.startForAgent(taskId, fallback);
  }

  async settled(taskId: string): Promise<Preview> {
    await this.states.get(taskId)?.booting;
    return this.get(taskId);
  }

  private urlFor(taskId: string, origin: URL, s: State): string {
    if (this.domain) return `${origin.protocol}//${taskId}.${this.domain}`;
    // Nested under ATAC's own atac.localhost, a preview is the same site as ATAC, so its plain cookie works in the
    // Preview tab's frame in every browser. Plain localhost is left for browsers that can't resolve atac.localhost.
    if (origin.hostname === "atac.localhost") return `http://${taskId}.atac.localhost:${this.serverPort}`;
    if (isLoopback(origin.hostname)) return `http://${taskId}.localhost:${this.serverPort}`;
    if (isLoopback(this.opts.host))
      throw new PreviewError(
        "ATAC only listens on this machine, so it can't give the preview its own address. Set ATAC_PREVIEW_DOMAIN to a wildcard domain, or listen on a reachable address with --host.",
      );
    const port = this.listen(taskId, s.proxyPort ?? 0);
    s.proxyPort = port;
    return `http://${origin.hostname}:${port}`;
  }

  private listen(taskId: string, port: number): number {
    const existing = this.listeners.get(taskId);
    if (existing) return existing.port!;
    const serve = (port: number) =>
      Bun.serve<PreviewWsData>({ hostname: this.opts.host, port, fetch: (req, server) => this.proxy(req, taskId, server), websocket: previewSocket });
    let server: Server<PreviewWsData>;
    try {
      server = serve(port);
    } catch {
      server = serve(0);
    }
    this.listeners.set(taskId, server);
    return server.port!;
  }

  private composeCmd(taskId: string, config: PreviewConfig, isolated = false): string[] {
    const [name, override] = isolated ? [testProject(taskId), "test-override.yaml"] : [project(taskId), "override.yaml"];
    return ["docker", "compose", "-p", name, "-f", config.file, "-f", join(this.dir(taskId), override)];
  }

  private async compose(taskId: string, worktree: string, config: PreviewConfig, args: string[], s: State, secrets: Record<string, string>) {
    const cmd = [...this.composeCmd(taskId, config), ...args];
    this.appendLog(s, `$ docker compose ${args.join(" ")}\n`);
    // Secrets reach Compose only through its environment, for ${NAME} in the file and for the services below, so their
    // values are never written to disk. Compose doesn't print them, but a failing command might, so the log hides them.
    const r = await run(cmd, worktree, { ...secrets, ...composeVars(s.url) });
    r.out = redact(r.out, secrets);
    this.appendLog(s, r.out);
    if (r.code !== 0) throw new PreviewError(`docker compose ${args[0]} failed. See the preview logs.`);
    return r.out;
  }

  private async boot(taskId: string, worktree: string, config: PreviewConfig, s: State) {
    const secrets = await this.opts.secretsOf(taskId);
    s.bootedWithShareEnvironment = this.opts.shares.active(taskId).length > 0;
    const publish = new Map<string, number[]>([[config.service, [config.port]]]);
    for (const r of config.routes) publish.set(r.service, [...new Set([...(publish.get(r.service) ?? []), r.port])]);
    const env = { ...(s.bootedWithShareEnvironment ? config.shareEnvironment : {}), ...(s.url && { ATAC_PREVIEW_URL: s.url }) };
    mkdirSync(this.dir(taskId), { recursive: true });
    writeFileSync(join(this.dir(taskId), "override.yaml"), overrideYaml(config.services, publish, env, Object.keys(secrets), this.memoryOf(config)));

    await this.compose(taskId, worktree, config, ["up", "-d", "--build", "--remove-orphans"], s, secrets);
    const port = (await this.compose(taskId, worktree, config, ["port", config.service, String(config.port)], s, secrets)).trim().split(":").pop();
    s.hostPort = Number(port);
    if (!s.hostPort) throw new PreviewError(`Service ${config.service} doesn't publish port ${config.port}`);
    s.routes = [];
    for (const r of config.routes) {
      const hostPort = Number((await this.compose(taskId, worktree, config, ["port", r.service, String(r.port)], s, secrets)).trim().split(":").pop());
      if (!hostPort) throw new PreviewError(`Service ${r.service} doesn't publish port ${r.port} for the route ${r.prefix}`);
      s.routes.push({ prefix: r.prefix, hostPort });
    }
    if (config.setup && !s.setupDone) {
      await this.compose(taskId, worktree, config, ["exec", "-T", config.service, "sh", "-c", config.setup], s, secrets);
      s.setupDone = true;
    }
    await this.waitHealthy(taskId, s, config);
    s.status = "running";
    this.save(taskId, s);
  }

  private async waitHealthy(taskId: string, s: State, config: PreviewConfig) {
    const path = config.health;
    const end = Date.now() + HEALTH_TIMEOUT_MS;
    let last = "";
    for (let i = 0; Date.now() < end; i++) {
      if (s.status !== "starting") throw new PreviewError("The preview was stopped");
      if (i % CONTAINER_CHECK_EVERY === CONTAINER_CHECK_EVERY - 1) {
        const ps = await run(["docker", "compose", "-p", project(taskId), "ps", "--status", "running", "-q", config.service]);
        if (ps.code === 0 && !ps.out.trim()) throw new PreviewError(`The ${config.service} container exited. See the container logs.`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${s.hostPort}${path}`, { redirect: "manual", signal: AbortSignal.timeout(5000) });
        await res.body?.cancel();
        if (res.status < 500) return;
        last = `HTTP ${res.status}`;
      } catch (e) {
        last = e instanceof Error ? e.message : String(e);
      }
      await Bun.sleep(1000);
    }
    throw new PreviewError(`The app didn't answer ${path} within ${HEALTH_TIMEOUT_MS / 1000}s (last: ${last})`);
  }

  async stop(taskId: string) {
    const s = this.states.get(taskId);
    if (!s) return;
    s.status = "stopped";
    await s.booting;
    const r = await run(["docker", "compose", "-p", project(taskId), "down"]);
    this.appendLog(s, `$ docker compose down\n${r.out}`);
    s.status = "stopped";
    s.error = null;
    this.save(taskId, s);
  }

  async destroy(taskId: string) {
    if (!this.states.has(taskId) && !existsSync(this.dir(taskId))) return;
    const s = this.states.get(taskId);
    if (s) s.status = "stopped";
    this.listeners.get(taskId)?.stop(true);
    this.listeners.delete(taskId);
    await this.jobs.clear(taskId);
    await run(["docker", "compose", "-p", project(taskId), "down", "-v", "--remove-orphans", "--timeout", "2"]).catch(() => {});
    await run(["docker", "compose", "-p", testProject(taskId), "down", "-v", "--remove-orphans", "--timeout", "2"]).catch(() => {});
    this.states.delete(taskId);
    this.tokens.delete(taskId);
    this.opts.shares.removeTask(taskId);
    rmSync(this.dir(taskId), { recursive: true, force: true });
  }

  async logs(taskId: string, opts: { service?: string; tail?: number } = {}): Promise<string> {
    const s = this.states.get(taskId);
    if (!s) return "";
    const r = await run(["docker", "compose", "-p", project(taskId), "logs", "--no-color", "--timestamps", "--tail", String(opts.tail ?? 200), ...(opts.service ? [opts.service] : [])]);
    return `${s.log}${r.out.trim() ? `\n--- container logs ---\n${redact(r.out, await this.opts.secretsOf(taskId))}` : ""}`;
  }

  private configFor(taskId: string): { worktree: string; config: PreviewConfig } {
    const worktree = this.opts.worktreeOf(taskId);
    if (!worktree) throw new PreviewError("This task is closed");
    const config = readPreviewConfig(worktree);
    if (!config) throw new PreviewError("No Compose file in this task has an x-atac.preview block");
    return { worktree, config };
  }

  async exec(taskId: string, service: string | undefined, command: string): Promise<Job> {
    const { worktree, config } = this.configFor(taskId);
    const target = service ?? config.service;
    if (!config.services.includes(target)) throw new PreviewError(`service must be one of ${config.services.join(", ")}`);
    if (this.states.get(taskId)?.status !== "running") throw new PreviewError("The preview isn't running");
    const secrets = await this.opts.secretsOf(taskId);
    const env = { ...secrets, ...composeVars(this.states.get(taskId)?.url ?? null) };
    const cmd = [...this.composeCmd(taskId, config), "exec", "-T", target, "sh", "-c", command];
    return this.jobs.start(taskId, { kind: "exec", service: target, command, isolated: false }, (append, track) => streamed(cmd, worktree, env, append, track));
  }

  /**
   * Runs x-atac.test. An isolated run starts a throwaway copy of the app as its own Compose project, with its own empty
   * volumes, runs the setup and the tests in it, and deletes it, so tests never touch the preview's data.
   */
  async runTests(taskId: string): Promise<Job> {
    const running = this.jobs.running(taskId, "test");
    if (running) return running;
    const { worktree, config } = this.configFor(taskId);
    const test = config.test;
    if (!test) throw new PreviewError("This project has no x-atac.test block, so ATAC doesn't know how to run its tests");
    const s = this.states.get(taskId);
    if (!test.isolated && s?.status !== "running") throw new PreviewError("The tests run in the preview (x-atac.test.isolated is false), so start the preview first");
    const secrets = await this.opts.secretsOf(taskId);
    const env = { ...secrets, ...composeVars(s?.url ?? null) };
    const base = this.composeCmd(taskId, config, test.isolated);
    const exec = (script: string) => [...base, "exec", "-T", test.service, "sh", "-c", script];

    let steps: Parameters<JobList["start"]>[2];
    if (!test.isolated) steps = (append, track) => streamed(exec(test.command), worktree, env, append, track);
    else {
      mkdirSync(this.dir(taskId), { recursive: true });
      const vars = { ...test.environment, ...(s?.url && { ATAC_PREVIEW_URL: s.url }), ATAC_TEST: "1" };
      writeFileSync(join(this.dir(taskId), "test-override.yaml"), overrideYaml(config.services, new Map(), vars, Object.keys(secrets), this.memoryOf(config)));
      steps = async (append, track) => {
        const step = async (cmd: string[]) => {
          append(`$ docker compose ${cmd.slice(base.length).join(" ")}\n`);
          return streamed(cmd, worktree, env, append, track);
        };
        try {
          const up = await step([...base, "up", "-d", "--build", "--remove-orphans"]);
          if (up !== 0) throw new PreviewError("The test copy of the app didn't start. Its output is above.");
          if (test.setup && (await step(exec(test.setup))) !== 0) throw new PreviewError("The setup failed in the test copy of the app. Its output is above.");
          return await step(exec(test.command));
        } finally {
          await run([...base, "down", "-v", "--remove-orphans", "--timeout", "2"], worktree, env);
        }
      };
    }
    const runId = crypto.randomUUID().slice(0, 8);
    this.opts.onTestRun?.(taskId, { runId, status: "running", command: test.command, isolated: test.isolated });
    return this.jobs.start(taskId, { kind: "test", service: test.service, command: test.command, isolated: test.isolated }, steps, (job) =>
      this.opts.onTestRun?.(taskId, {
        runId,
        status: job.status,
        command: job.command,
        isolated: job.isolated,
        ...(job.exitCode !== null && { exitCode: job.exitCode }),
        durationMs: (job.finishedAt ?? Date.now()) - job.startedAt,
        output: redact(job.output.slice(-TEST_OUTPUT_IN_CHAT), secrets),
      }),
    );
  }

  async job(taskId: string, id?: string): Promise<Job | null> {
    const job = this.jobs.get(taskId, id);
    return job && { ...job, output: redact(job.output, await this.opts.secretsOf(taskId)) };
  }

  async waitFor(taskId: string, id: string, ms: number): Promise<Job | null> {
    const job = this.jobs.get(taskId, id);
    if (job) await Promise.race([job.done, Bun.sleep(ms)]);
    return this.job(taskId, id);
  }

  cancelJob(taskId: string, id: string) {
    this.jobs.get(taskId, id)?.cancel();
  }

  sharing(taskId: string, origin: URL): PreviewSharing {
    if (!this.domain)
      return {
        available: false,
        reason:
          "Sharing needs a preview domain. Without one, previews open on *.localhost or through this ATAC's own address, which only you can reach. Settings, under Previews, shows what ATAC checked and what's missing.",
      };
    const base = this.states.get(taskId)?.url ?? `${origin.protocol}//${taskId}.${this.domain}`;
    const links = this.opts.shares.active(taskId).map((l) => ({ id: l.id, url: `${base}${SHARE_PATH}${l.secret}`, createdAt: l.createdAt, expiresAt: l.expiresAt }));
    return { available: true, shareEnvironment: this.shareEnvironment(taskId), links };
  }

  private shareEnvironment(taskId: string): Record<string, string> {
    const worktree = this.opts.worktreeOf(taskId);
    try {
      return (worktree && readPreviewConfig(worktree)?.shareEnvironment) || {};
    } catch {
      return {};
    }
  }

  async share(taskId: string, origin: URL, hours: unknown): Promise<PreviewSharing> {
    const before = this.sharing(taskId, origin);
    if (!before.available) throw new PreviewError(before.reason);
    this.opts.shares.create(taskId, hours);
    if (Object.keys(before.shareEnvironment).length) await this.restartWithShareEnvironment(taskId, origin);
    return this.sharing(taskId, origin);
  }

  private async restartWithShareEnvironment(taskId: string, origin: URL) {
    const s = this.states.get(taskId);
    if (!s || (s.status !== "running" && s.status !== "starting") || s.bootedWithShareEnvironment) return;
    await this.stop(taskId);
    await this.startFrom(taskId, this.lastUserOrigin ?? origin);
  }

  revokeShare(taskId: string, id: string, origin: URL): PreviewSharing {
    this.opts.shares.revoke(taskId, id);
    return this.sharing(taskId, origin);
  }

  services(taskId: string): string[] | null {
    const worktree = this.opts.worktreeOf(taskId);
    if (!this.states.has(taskId) || !worktree) return null;
    try {
      return readPreviewConfig(worktree)?.services ?? null;
    } catch {
      return null;
    }
  }

  signedIn(taskId: string): { url: string; cookie: { name: string; value: string } } | null {
    const s = this.states.get(taskId);
    if (s?.status !== "running" || !s.url) return null;
    s.lastActive = Date.now();
    let token = this.tokens.get(taskId);
    if (!token) this.tokens.set(taskId, (token = randomToken()));
    return { url: s.url, cookie: { name: `atac_preview_${taskId}`, value: token } };
  }

  async fetchAsUser(taskId: string, input: { method: string; path: string; headers: Record<string, string>; body?: string }) {
    const target = this.signedIn(taskId);
    if (!target) throw new PreviewError("The preview isn't running");
    const url = new URL(input.path, target.url);
    const headers = new Headers(input.headers);
    for (const name of ["host", "x-forwarded-proto", "x-forwarded-host", "x-forwarded-port"]) headers.delete(name);
    headers.set("host", url.host);
    headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    headers.set("x-forwarded-host", url.host);
    headers.set("cookie", [headers.get("cookie"), `${target.cookie.name}=${target.cookie.value}`].filter(Boolean).join("; "));
    const req = new Request(url, { method: input.method, headers, body: input.body });
    const res = await this.proxy(req, taskId, LOCAL_PROXY_PEER);
    const secrets = await this.opts.secretsOf(taskId);
    return { url: url.href, res, redact: (text: string) => redact(text, secrets) };
  }

  openUrl(taskId: string): string {
    const s = this.states.get(taskId);
    if (!s?.url) throw new PreviewError("Start the preview first");
    const now = Date.now();
    for (const [c, v] of this.codes) if (v.expiresAt < now) this.codes.delete(c);
    const code = randomToken();
    this.codes.set(code, { taskId, expiresAt: now + 60_000 });
    return `${s.url}/__atac/login?code=${code}`;
  }

  async proxy(req: Request, taskId: string, server: Upgrader): Promise<Response> {
    const url = new URL(req.url);
    const cookieName = `atac_preview_${taskId}`;
    const origin = publicOrigin(req, server.requestIP(req)?.address, !!this.opts.httpsOrigin);

    if (url.pathname === "/__atac/login") {
      const entry = this.codes.get(url.searchParams.get("code") ?? "");
      this.codes.delete(url.searchParams.get("code") ?? "");
      if (!entry || entry.taskId !== taskId || entry.expiresAt < Date.now())
        return page(401, "This link has expired", "Open the preview again from ATAC.");
      let token = this.tokens.get(taskId);
      if (!token) this.tokens.set(taskId, (token = randomToken()));
      const https = origin.proto === "https";
      const headers = new Headers({ location: "/" });
      headers.append("set-cookie", `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${https ? "; Secure" : ""}`);
      // When the preview is on another site than ATAC (such as <task>.localhost next to localhost), its frame in the
      // Preview tab gets no Lax cookie. A partitioned cookie lives only inside frames on ATAC's page; Chrome and Firefox
      // honour it, Safari doesn't. Browsers take Secure cookies over https and on *.localhost.
      if (https || url.hostname === "localhost" || url.hostname.endsWith(".localhost"))
        headers.append("set-cookie", `${cookieName}=${token}; Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=86400`);
      return new Response(null, { status: 302, headers });
    }

    if (url.pathname === FRAME_SCRIPT_PATH)
      return new Response(FRAME_SCRIPT, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });

    if (url.pathname.startsWith(SHARE_PATH)) {
      const share = this.opts.shares.check(taskId, url.pathname.slice(SHARE_PATH.length));
      if (!share) return page(410, "This link no longer works", "It expired, or the person who shared it revoked it. Ask them for a new link.");
      const maxAge = Math.max(1, Math.floor((share.expiresAt - Date.now()) / 1000));
      const secure = origin.proto === "https" ? "; Secure" : "";
      const headers = new Headers({ location: "/", "set-cookie": `${cookieName}=${SHARE_COOKIE_PREFIX}${share.secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}` });
      return new Response(null, { status: 302, headers });
    }

    const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/).filter(Boolean);
    const signedIn = cookies.filter((c) => c.startsWith(`${cookieName}=`)).map((c) => c.slice(cookieName.length + 1));
    const token = this.tokens.get(taskId);
    const owner = !!token && signedIn.includes(token);
    if (!owner) {
      const keys = signedIn.filter((v) => v.startsWith(SHARE_COOKIE_PREFIX)).map((v) => v.slice(SHARE_COOKIE_PREFIX.length));
      if (!keys.length) return page(401, "Sign in through ATAC", "Open this preview from its task in ATAC.");
      if (!keys.some((key) => this.opts.shares.check(taskId, key))) return page(410, "This link no longer works", "It expired, or the person who shared it revoked it. Ask them for a new link.");
    }

    const s = this.states.get(taskId);
    if (s?.status === "starting") return page(503, "The preview is starting", "Reload in a few seconds.");
    if (s?.status !== "running" || !s.hostPort)
      return page(503, "This preview isn't running", owner ? "Start it from the task's Preview tab in ATAC." : "Ask the person who shared it to start it again.");
    s.lastActive = Date.now();

    const route = s.routes?.find((r) => url.pathname === r.prefix || url.pathname.startsWith(`${r.prefix}/`));
    const upstreamPort = route?.hostPort ?? s.hostPort;
    const upstreamPath = route ? url.pathname.slice(route.prefix.length) || "/" : url.pathname;

    const headers = new Headers(req.headers);
    if (route) headers.set("x-forwarded-prefix", route.prefix);
    const kept = cookies.filter((c) => !c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith("atac_preview_"));
    if (kept.length) headers.set("cookie", kept.join("; "));
    else headers.delete("cookie");
    headers.set("x-forwarded-proto", origin.proto);
    headers.set("x-forwarded-host", origin.host);
    headers.set("x-forwarded-port", origin.port);

    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
      const data = await connectUpstream(`ws://127.0.0.1:${upstreamPort}${upstreamPath}${url.search}`, headers, protocols);
      if (!data) return page(502, "The app isn't answering", "Check the preview logs in ATAC.");
      const chosen = data.upstream.protocol;
      s.proxiedSockets++;
      data.release = () => {
        s.proxiedSockets--;
        s.lastActive = Date.now();
      };
      if (server.upgrade(req, { data, headers: chosen ? { "sec-websocket-protocol": chosen } : undefined })) return undefined as unknown as Response;
      data.release();
      data.upstream.close();
      return page(400, "Upgrade failed", "The browser's WebSocket request was not valid.");
    }

    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${upstreamPort}${upstreamPath}${url.search}`, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
        redirect: "manual",
      });
    } catch {
      return page(502, "The app isn't answering", "Check the preview logs in ATAC.");
    }
    // fetch has already decompressed the body, so its encoding and length headers no longer match.
    const out = new Headers(res.headers);
    out.delete("content-encoding");
    out.delete("content-length");
    if (owner && isPreviewTabPage(req, res, out))
      return new Response(injectFrameScript(await res.text()), { status: res.status, statusText: res.statusText, headers: out });
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  }

  shutdown() {
    clearInterval(this.sweeper);
    for (const server of this.listeners.values()) server.stop(true);
  }
}
