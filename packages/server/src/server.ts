import type { ClientMessage, ServerMessage, TerminalClientMessage } from "@atac/shared";
import type { ServerWebSocket } from "bun";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { AgentTools } from "./agent-tools.ts";
import { Publisher } from "./publish.ts";
import { agentsFromEnv, AgentStore, type AgentSpec } from "./agents.ts";
import { Auth, AuthError, RateLimiter, SESSION_COOKIE } from "./auth.ts";
import { openDb } from "./db.ts";
import { Dictation } from "./dictation.ts";
import { eventImage, forClient } from "./event-images.ts";
import { historyPage } from "./history.ts";
import { getProfile, updateProfile } from "./profile.ts";
import { handleFiles } from "./files.ts";
import { handleUpload, serveUpload } from "./uploads.ts";
import { GitError } from "./git.ts";
import { SETUP_LABEL, SETUP_PROMPT, SETUP_TITLE, watchPreviewSetup } from "./preview-setup.ts";
import { PreviewError, PreviewManager, previewSocket, type PreviewWsData } from "./previews.ts";
import { PING_PATH, PreviewDomain } from "./preview-domain.ts";
import { PreviewShares } from "./preview-shares.ts";
import { checkSecrets } from "./secret-checks.ts";
import { SecretStore, secretName, secretValue } from "./secrets.ts";
import { McpTokens, RemoteMcp } from "./remote-mcp.ts";
import { Push } from "./push.ts";
import { GitHub } from "./github.ts";
import { Setup } from "./setup.ts";
import { Skills } from "./skills.ts";
import { ProjectSources } from "./project-sources.ts";
import { appDir, installKind, Updater } from "./updates.ts";
import { UserError } from "./errors.ts";
import { TaskManager } from "./tasks.ts";
import { TerminalManager } from "./terminal.ts";

export type ServerOptions = {
  dataDir: string;
  host: string;
  port: number;
  webDir?: string;
  origins?: string[];
  localToken?: string;
  previewDomain?: string;
  agents?: AgentSpec[];
  home?: string;
};

type AppWsData = { kind: "app"; unsubscribes: Map<string, () => void>; stopTask: () => void; stopAgents: () => void; active: boolean };
/** Terminal scope for installing and signing in to agent CLIs, outside any task. Shells start in the home folder. */
const AGENT_SETUP = "agentsetup";
/** Long enough to sign in through a browser on a phone, which drops the terminal's connection while it's away. */
const SETUP_UNWATCHED_MS = 15 * 60_000;

type TerminalWsData = { kind: "terminal"; taskId: string; termId: string; cols: number; rows: number };
type WsData = AppWsData | TerminalWsData | PreviewWsData;

const json = (data: unknown, status = 200) => Response.json(data, { status });
const error = (message: string, status: number) => json({ error: message }, status);

export function openState(dataDir: string) {
  mkdirSync(join(dataDir, "worktrees"), { recursive: true });
  return openDb(join(dataDir, "atac.db"));
}

export function startServer(opts: ServerOptions) {
  const db = openState(opts.dataDir);
  const auth = new Auth(db, opts.localToken);
  const agents = new AgentStore(db, join(opts.dataDir, "probe"), opts.agents ?? agentsFromEnv());
  const tasks = new TaskManager(db, opts.dataDir, agents);
  const secrets = new SecretStore(db);
  const github = new GitHub(db);
  const previewShares = new PreviewShares(db);
  const projectOf = (taskId: string) => tasks.getTask(taskId).projectId;
  const previews = new PreviewManager(opts.dataDir, {
    domain: opts.previewDomain,
    host: opts.host,
    httpsOrigin: !!opts.origins?.[0]?.startsWith("https:"),
    worktreeOf: (id) => tasks.worktree(id),
    secretsOf: (id) => secrets.previewValues(projectOf(id), () => github.token()),
    shares: previewShares,
    agentRunning: (id) => {
      try {
        const status = tasks.getTask(id).status;
        return status === "running";
      } catch {
        return false;
      }
    },
    onTestRun: (id, run) => tasks.testRun(id, run),
  });
  const previewDomain = new PreviewDomain(opts.previewDomain, opts.origins?.[0], (domain) => previews.setDomain(domain));
  tasks.subscribe({
    onEvent() {},
    onTask: (t) => void ((t.status === "merged" || t.status === "discarded") && previews.destroy(t.id)),
  });
  watchPreviewSetup(tasks, previews);
  const loopback = ["0.0.0.0", "::", ""].includes(opts.host) ? "127.0.0.1" : opts.host.includes(":") ? `[${opts.host}]` : opts.host;
  const publisher = new Publisher(tasks, github);
  const agentTools: AgentTools = new AgentTools(tasks, previews, publisher, secrets, (): string => `http://${loopback}:${previews.serverPort}`);
  tasks.mcpServers = (id) => [agentTools.mcpServer(id)];
  tasks.agentEnv = () => github.agentEnv();
  const terminals = new TerminalManager((id) => (id === AGENT_SETUP ? homedir() : tasks.worktree(id)));
  tasks.subscribe({
    onEvent() {},
    onTask: (t) => void ((t.status === "merged" || t.status === "discarded") && terminals.kill(t.id)),
    onRemove: (id) => terminals.kill(id),
  });
  const dictation = new Dictation(db, join(opts.dataDir, "whisper"));
  const mcpTokens = new McpTokens(db);
  const remoteMcp = new RemoteMcp(mcpTokens, tasks, agents);
  const appSockets = new Set<AppWsData>();
  const push = new Push(db, tasks, opts.origins, () => [...appSockets].some((s) => s.active));
  const setup = new Setup(db, agents, github, previews);
  const sources = new ProjectSources(db, tasks, github);
  const skills = new Skills(db, join(opts.dataDir, "skills"), opts.home);
  try {
    skills.sync();
  } catch (e) {
    console.error("Couldn't link skills:", e);
  }
  // Bun sets NODE_ENV=test under bun test, where nothing should call GitHub on a timer.
  const updates = new Updater(db, opts.dataDir, tasks, { appDir, install: installKind(), autoCheck: process.env.NODE_ENV !== "test" });
  const authLimiter = new RateLimiter(20, 60_000);

  /**
   * Returns the browser origin when the request is allowed to act with the session cookie.
   * Browsers always send Origin on cross-site and on non-GET requests, so this blocks CSRF
   * and cross-site WebSocket hijacking.
   */
  function trustedOrigin(req: Request): string | null {
    const origin = req.headers.get("origin");
    if (!origin) return null;
    if (opts.origins?.length) return opts.origins.includes(origin) ? origin : null;
    try {
      return new URL(origin).host === req.headers.get("host") ? origin : null;
    } catch {
      return null;
    }
  }

  function sessionToken(req: Request): string | undefined {
    const cookie = req.headers.get("cookie") ?? "";
    return cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`))?.[1];
  }

  function sessionCookie(token: string, secure: boolean, maxAge = 30 * 24 * 3600) {
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  }

  const withSession = (token: string, origin: string, body: unknown = { ok: true }) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json", "set-cookie": sessionCookie(token, origin.startsWith("https:")) },
    });

  async function handleAuth(req: Request, path: string, ip: string): Promise<Response> {
    if (path === "/api/auth/state" && req.method === "GET")
      return json({ authenticated: auth.isValidSession(sessionToken(req)), hasCredentials: auth.hasCredentials() });

    const origin = trustedOrigin(req);
    if (!origin) return error("Origin not allowed", 403);
    if (path === "/api/auth/handoff" && req.method === "POST") {
      const token = sessionToken(req);
      if (!auth.isValidSession(token)) return error("Sign in first", 401);
      return json({ code: auth.createHandoff(token!) });
    }
    if (path === "/api/auth/desktop" && req.method === "POST") {
      const token = sessionToken(req);
      if (!auth.isValidSession(token)) return error("Sign in first", 401);
      const body = (await req.json().catch(() => ({}))) as { challenge?: unknown };
      return json({ code: auth.createDesktopCode(token!, String(body.challenge ?? "")) });
    }
    if (!authLimiter.allow(ip)) return error("Too many attempts, wait a minute", 429);
    const body = (await req.json().catch(() => ({}))) as Record<string, any>;

    switch (path) {
      case "/api/auth/register/options":
        return json(await auth.registrationOptions(String(body.code ?? ""), origin));
      case "/api/auth/register/verify":
        return withSession(await auth.verifyRegistration(body.challengeId, body.response, origin, String(body.deviceName ?? "Device")), origin);
      case "/api/auth/login/options":
        return json(await auth.authenticationOptions(origin));
      case "/api/auth/login/verify":
        return withSession(await auth.verifyAuthentication(body.challengeId, body.response, origin), origin);
      case "/api/auth/logout": {
        const token = sessionToken(req);
        if (token) auth.logout(token);
        return new Response(null, { status: 204, headers: { "set-cookie": sessionCookie("", false, 0) } });
      }
    }
    return error("Not found", 404);
  }

  async function handleApi(req: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    const isUpload = /^\/api\/tasks\/\w+\/uploads$/.test(path) || path === "/api/dictation/transcribe";
    const body = req.method === "POST" && !isUpload ? ((await req.json().catch(() => ({}))) as Record<string, any>) : {};
    let m: RegExpMatchArray | null;

    if (path === "/api/agents") {
      if (req.method === "GET") return json(agents.list());
      if (req.method === "POST") return json(agents.add({ preset: body.preset, name: body.name, command: body.command }));
    }
    if (path === "/api/client-errors" && req.method === "POST") {
      const text = [body.message, body.details, body.stack, body.componentStack].filter((v) => typeof v === "string" && v).join("\n");
      console.error(`A device hit an error:\n${text.slice(0, 8000)}`);
      return json({ ok: true });
    }
    if (path === "/api/agents/presets" && req.method === "GET") return json(agents.presets());
    if ((m = path.match(/^\/api\/agents\/([\w-]+)(?:\/(probe|setup|update|refresh))?$/))) {
      const [, id, action] = m as [string, string, string | undefined];
      if (req.method === "POST" && action === "probe") return json(await agents.probe(id));
      if (req.method === "POST" && (action === "setup" || action === "update")) {
        const agent = agents.get(id);
        return json({ scope: AGENT_SETUP, terminal: terminals.create(AGENT_SETUP, false, {
            name: agent.name,
            command: action === "update" ? agents.updateCommand(id) : agents.setupCommand(id, browserIsRemote(req, url)),
            unwatchedMs: SETUP_UNWATCHED_MS,
          }) });
      }
      if (req.method === "POST" && action === "refresh") {
        agents.refresh();
        return json(agents.get(id));
      }
      if (req.method === "POST" && !action) return json(agents.update(id, { name: body.name, command: body.command, defaults: body.defaults }));
      if (req.method === "DELETE" && !action) {
        agents.remove(id);
        return json({ ok: true });
      }
    }

    if (path === "/api/update" && req.method === "GET") return json(updates.state());
    if (path === "/api/update/check" && req.method === "POST") return json(await updates.check());
    if (path === "/api/update/channel" && req.method === "POST") return json(await updates.setChannel(body.channel));
    if (path === "/api/update/start" && req.method === "POST") return json(updates.start());
    if (path === "/api/update/cancel" && req.method === "POST") return json(updates.cancel());
    if (path === "/api/setup" && req.method === "GET") return json(await setup.checks(new URL(req.headers.get("origin") ?? opts.origins?.[0] ?? url.origin)));
    if (path === "/api/git-identity") {
      if (req.method === "GET") return json(await setup.identity());
      if (req.method === "POST") return json(await setup.setIdentity(body));
    }
    if (path === "/api/github" && req.method === "GET") return json(await github.state());
    if (path === "/api/github/client-id" && req.method === "POST") {
      github.setClientId(body.clientId);
      return json(await github.state());
    }
    if (path === "/api/github/device") {
      if (req.method === "POST") return json(await github.startDeviceFlow());
      if (req.method === "DELETE") {
        github.cancelDeviceFlow();
        return json(await github.state());
      }
    }
    if (path === "/api/github/agents" && req.method === "POST") {
      github.setShareWithAgents(body.on);
      return json(await github.state());
    }
    if (path === "/api/github/disconnect" && req.method === "POST") {
      github.disconnect();
      return json(await github.state());
    }
    if (path === "/api/github/repos" && req.method === "GET") return json(await github.repos());

    if (path === "/api/push") {
      if (req.method === "GET") return json({ publicKey: push.publicKey });
      if (req.method === "POST") {
        push.subscribe(body);
        return json({ ok: true });
      }
    }
    if (path === "/api/push/unsubscribe" && req.method === "POST") {
      push.unsubscribe(body.endpoint);
      return json({ ok: true });
    }
    if (path === "/api/push/test" && req.method === "POST") {
      const failures = await push.notify({ title: "ATAC", body: "Notifications work on this device.", url: "/", tag: "test" });
      if (failures.length) return error(`The push service refused: ${failures.join("; ")}`, 502);
      return json({ ok: true });
    }

    if (path === "/api/mcp-tokens") {
      if (req.method === "GET") return json(mcpTokens.list());
      if (req.method === "POST") return json(mcpTokens.create(body.name, body.access));
    }
    if ((m = path.match(/^\/api\/mcp-tokens\/([\w-]+)$/)) && req.method === "DELETE") {
      mcpTokens.revoke(m[1]!);
      return json({ ok: true });
    }

    if (path === "/api/skills") {
      if (req.method === "GET") return json(await skills.list());
      if (req.method === "POST") return json(await skills.add(body.source));
    }
    if ((m = path.match(/^\/api\/skills\/([\w-]+)(?:\/(update|enabled))?$/))) {
      const [, id, action] = m as [string, string, string | undefined];
      if (req.method === "POST" && action === "update") return json(await skills.update(id));
      if (req.method === "POST" && action === "enabled") return json(await skills.setEnabled(id, body.name, body.enabled));
      if (req.method === "DELETE" && !action) return json(await skills.remove(id));
    }

    if (path === "/api/profile") {
      if (req.method === "GET") return json(getProfile(db));
      if (req.method === "POST") return json(updateProfile(db, body));
    }
    if (path === "/api/dictation") {
      if (req.method === "GET") return json(dictation.state());
      if (req.method === "POST") return json(dictation.update(body));
    }
    if (path === "/api/dictation/warm-up" && req.method === "POST") {
      dictation.warmUp();
      return json({ ok: true });
    }
    if (path === "/api/dictation/transcribe" && req.method === "POST")
      return json(await dictation.transcribe(new Uint8Array(await req.arrayBuffer()), url.searchParams.get("hint") ?? undefined));
    if ((m = path.match(/^\/api\/dictation\/models\/([\w-]+)$/))) {
      if (req.method === "POST") return json(dictation.install(m[1]!));
      if (req.method === "DELETE") return json(dictation.removeModel(m[1]!));
    }

    if (path === "/api/projects/root") {
      if (req.method === "GET") return json({ path: sources.root() });
      if (req.method === "POST") return json({ path: sources.setRoot(body.path) });
    }
    if (path === "/api/projects/browse" && req.method === "GET") return json(await sources.browse(url.searchParams.get("path") ?? undefined));
    // Cloning a large repository takes longer than Bun's 10 second idle limit.
    if (path === "/api/projects/clone" && req.method === "POST") {
      server.timeout(req, 600);
      return json(await sources.clone(body.url, body.name));
    }
    if (path === "/api/projects/new" && req.method === "POST") {
      server.timeout(req, 120);
      return json(await sources.create(body.name, body.github));
    }
    if (path === "/api/projects") {
      if (req.method === "GET") return json(tasks.listProjects());
      if (req.method === "POST") return json(await tasks.addProject({ path: String(body.path ?? ""), name: body.name, initGit: !!body.initGit }));
    }
    if ((m = path.match(/^\/api\/projects\/(\w+)\/preview-setup$/)) && req.method === "POST") {
      const task = await tasks.createTask({ projectId: m[1]!, agentId: String(body.agentId), prompt: SETUP_PROMPT, title: SETUP_TITLE, label: SETUP_LABEL });
      tasks.setPreviewSetup(task.id, { attempt: 1, origin: req.headers.get("origin") ?? url.origin });
      return json(task);
    }
    if ((m = path.match(/^\/api\/projects\/(\w+)\/preview-github$/))) {
      const id = m[1]!;
      tasks.project(id);
      if (req.method === "POST") secrets.setSharesGitHub(id, body.on === true);
      const account = await github.account();
      return json({ on: secrets.sharesGitHub(id), login: account?.login ?? null, overriddenBySecret: secrets.list(id).some((s) => s.name === "GH_TOKEN") });
    }
    if ((m = path.match(/^\/api\/projects\/(\w+)\/secrets(?:\/(\w+))?$/))) {
      const [, id, name] = m as [string, string, string | undefined];
      tasks.project(id);
      if (req.method === "GET" && !name) return json(secrets.list(id));
      if (req.method === "POST" && name) {
        const entry = { [secretName(name)]: secretValue(name, body.value) };
        await checkSecrets(entry, [tasks.project(id).path], github.fetch);
        secrets.set(id, entry);
        return json(secrets.list(id));
      }
      if (req.method === "DELETE" && name) {
        secrets.remove(id, name);
        return json(secrets.list(id));
      }
    }
    if ((m = path.match(/^\/api\/projects\/(\w+)\/branches$/)) && req.method === "GET") return json(await tasks.branches(m[1]!));
    if ((m = path.match(/^\/api\/projects\/(\w+)\/icon$/))) {
      if (req.method === "POST") return json(tasks.setProjectIcon(m[1]!, body.icon ?? null));
      if (req.method === "GET") {
        const icon = tasks.projectIcon(m[1]!);
        if (!icon) return error("No icon", 404);
        return new Response("file" in icon ? Bun.file(icon.file) : new Blob([new Uint8Array(icon.bytes)]), {
          headers: {
            ...("type" in icon ? { "content-type": icon.type } : {}),
            // Project files are untrusted: an SVG opened directly must not run scripts on this origin.
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
            "x-content-type-options": "nosniff",
            "cache-control": "private, max-age=86400",
          },
        });
      }
    }
    if ((m = path.match(/^\/api\/projects\/(\w+)\/fetch$/)) && req.method === "POST") {
      server.timeout(req, 120);
      return json(await sources.fetch(m[1]!));
    }
    if ((m = path.match(/^\/api\/projects\/(\w+)$/)) && req.method === "DELETE") {
      await tasks.forgetProject(m[1]!);
      return json({ ok: true });
    }
    if (path === "/api/tasks/archived" && req.method === "DELETE") return json({ removed: await tasks.removeArchived() });

    if (path === "/api/tasks") {
      if (req.method === "GET") return json(tasks.listTasks(url.searchParams.get("projectId") ?? undefined));
      if (req.method === "POST")
        return json(
          await tasks.createTask({
            projectId: String(body.projectId),
            agentId: String(body.agentId),
            prompt: String(body.prompt ?? ""),
            title: typeof body.title === "string" ? body.title : undefined,
            config: body.config,
            start: body.start !== false,
            baseRef: typeof body.baseRef === "string" ? body.baseRef : undefined,
          }),
        );
    }

    if ((m = path.match(/^\/api\/tasks\/(\w+)\/uploads$/)) && req.method === "POST") {
      const worktree = tasks.worktree(m[1]!);
      if (!worktree) throw new UserError("This task is closed");
      return json(await handleUpload(req, worktree));
    }
    if ((m = path.match(/^\/api\/tasks\/(\w+)\/uploads\/([^/]+)$/)) && req.method === "GET") {
      const worktree = tasks.worktree(m[1]!);
      if (!worktree) return error("This task is closed, so its uploads are gone", 404);
      return serveUpload(worktree, m[2]!);
    }
    if ((m = path.match(/^\/api\/tasks\/(\w+)\/files(\/.*)?$/))) {
      const worktree = tasks.worktree(m[1]!);
      if (!worktree) throw new UserError("This task is closed, so its files are gone");
      const res = await handleFiles(req, url, worktree, m[2] ?? "", tasks.getTask(m[1]!).baseRef);
      if (res) return res;
    }
    if (path === "/api/preview-domain") {
      if (req.method === "GET") return json(previewDomain.state());
      if (req.method === "POST") return json(await previewDomain.check());
    }
    if ((m = path.match(/^\/api\/tasks\/(\w+)\/preview\/shares(?:\/(\w+))?$/))) {
      const [, id, shareId] = m as [string, string, string | undefined];
      tasks.getTask(id);
      const origin = new URL(req.headers.get("origin") ?? url.origin);
      if (req.method === "GET" && !shareId) return json(previews.sharing(id, origin));
      if (req.method === "POST" && !shareId) {
        if (!tasks.worktree(id)) throw new UserError("This task is closed");
        return json(await previews.share(id, origin, body.hours));
      }
      if (req.method === "DELETE" && shareId) return json(previews.revokeShare(id, shareId, origin));
    }
    if ((m = path.match(/^\/api\/tasks\/(\w+)\/preview(?:\/(\w+))?$/))) {
      const [, id, action] = m as [string, string, string | undefined];
      tasks.getTask(id);
      if (req.method === "GET") {
        if (!action) return json(await previews.get(id));
        if (action === "logs") return new Response(await previews.logs(id), { headers: { "content-type": "text/plain; charset=utf-8" } });
        if (action === "open") return new Response(null, { status: 302, headers: { location: previews.openUrl(id) } });
      }
      if (req.method === "POST") {
        if (action === "start") return json(await previews.start(id, new URL(req.headers.get("origin") ?? url.origin)));
        if (action === "stop") {
          await previews.stop(id);
          return json(await previews.get(id));
        }
        if (action === "tests") {
          await previews.runTests(id);
          return json(await previews.get(id));
        }
      }
    }
    if ((m = path.match(/^\/api\/tasks\/(\w+)\/terminals(?:\/(\w+))?$/))) {
      const [, id, termId] = m as [string, string, string | undefined];
      if (id !== AGENT_SETUP) tasks.getTask(id);
      if (req.method === "GET" && !termId) return json(terminals.list(id));
      if (req.method === "POST" && !termId) return json(terminals.create(id, body.first === true));
      if (req.method === "DELETE" && termId) {
        terminals.close(id, termId);
        return json({ ok: true });
      }
    }

    if (req.method === "GET" && (m = path.match(/^\/api\/tasks\/(\w+)\/events\/(\d+)\/images\/(\d+)$/))) {
      const [, id, seq, n] = m as unknown as [string, string, string, string];
      tasks.getTask(id);
      return eventImage(tasks.event(id, Number(seq)), Number(n)) ?? new Response("Not found", { status: 404 });
    }
    if ((m = path.match(/^\/api\/tasks\/(\w+)(?:\/(\w+))?$/))) {
      const [, id, action] = m as [string, string, string | undefined];
      if (req.method === "DELETE" && !action) {
        await tasks.remove(id);
        return json({ ok: true });
      }
      if (req.method === "GET") {
        if (!action) return json(tasks.getTask(id));
        if (action === "events") return json(tasks.events(id, Number(url.searchParams.get("after") ?? 0)));
        if (action === "history") {
          tasks.getTask(id);
          return json(historyPage(tasks, id, { before: Number(url.searchParams.get("before")) || undefined }));
        }
        if (action === "diff") return new Response(await tasks.diff(id), { headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      if (req.method === "POST") {
        switch (action) {
          case "prompt": {
            const text = String(body.text ?? "").trim();
            const files = await tasks.attachments(id, body.attachments);
            if (!text && !files.length) throw new UserError("Write a message first");
            void tasks.prompt(id, text, undefined, files).catch(() => {});
            return json({ ok: true });
          }
          case "archive":
            tasks.archive(id, body.archived !== false);
            return json(tasks.getTask(id));
          case "config":
            tasks.setConfig(id, body.config);
            return json(tasks.getTask(id));
          case "cancel":
            tasks.cancel(id);
            return json({ ok: true });
          case "sendNow":
            tasks.sendNow(id, String(body.id));
            return json({ ok: true });
          case "unqueue":
            tasks.unqueue(id, String(body.id));
            return json(tasks.getTask(id));
          case "permission":
            tasks.answerPermission(id, String(body.requestId), body.optionId ? String(body.optionId) : null);
            return json({ ok: true });
          case "secrets": {
            const requestId = String(body.requestId);
            if (body.values === null) {
              tasks.answerSecrets(id, requestId, null);
              return json({ ok: true });
            }
            const asked = new Set(tasks.pendingSecrets(id, requestId));
            const given = Object.entries((body.values ?? {}) as Record<string, unknown>).filter(([, v]) => v !== "" && v !== undefined && v !== null);
            const values: Record<string, string> = {};
            for (const [name, value] of given) {
              if (!asked.has(name)) throw new UserError(`The agent didn't ask for ${name}`);
              values[name] = secretValue(name, value);
            }
            await checkSecrets(values, [tasks.worktree(id), tasks.project(projectOf(id)).path].filter((d): d is string => !!d), github.fetch);
            secrets.set(projectOf(id), values);
            tasks.answerSecrets(id, requestId, Object.keys(values));
            return json({ ok: true });
          }
          case "revert":
            await tasks.revertFile(id, String(body.file));
            return json({ ok: true });
          case "merge":
            return json(await publisher.merge(id, { push: body.push === true, keepOpen: body.keepOpen === true }, body.message));
          case "push":
            return json(await publisher.push(id, body.message));
          case "pullRequest":
            return json(await publisher.pullRequest(id, body));
          case "discard":
            await tasks.discard(id);
            return json({ ok: true });
        }
      }
    }
    return error("Not found", 404);
  }

  function serveStatic(path: string): Response {
    if (!opts.webDir) return error("The web UI is not built. Run `bun run build`, or use `bun run dev`.", 404);
    const root = resolve(opts.webDir);
    const file = normalize(join(root, decodeURIComponent(path)));
    if (file.startsWith(root + "/") && existsSync(file) && statSync(file).isFile()) {
      const immutable = path.startsWith("/assets/");
      return new Response(Bun.file(file), { headers: { "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache" } });
    }
    return new Response(Bun.file(join(root, "index.html")), { headers: { "content-type": "text/html", "cache-control": "no-cache" } });
  }

  const server = Bun.serve<WsData>({
    hostname: opts.host,
    port: opts.port,
    async fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === PING_PATH) return new Response(previewDomain.nonce, { headers: { "cache-control": "no-store" } });
      const previewId = previews.matchHost(req.headers.get("host"));
      if (previewId) return previews.proxy(req, previewId, server);
      const path = url.pathname;
      const ip = server.requestIP(req)?.address ?? "unknown";
      try {
        if (path.startsWith("/api/auth/")) return await handleAuth(req, path, ip);
        if (path === "/mcp") {
          if (authLimiter.exceeded(`mcp:${ip}`)) return error("Too many attempts, wait a minute", 429);
          // wait_for_thread holds the request for up to 110 seconds; Bun drops idle requests after 10.
          server.timeout(req, 120);
          const res = await remoteMcp.handle(req, opts.origins?.[0] ?? url.origin);
          if (res.status === 401) authLimiter.recordFailure(`mcp:${ip}`);
          return res;
        }
        if (path.startsWith("/agent-tools/")) {
          server.timeout(req, 0);
          return await agentTools.handle(req, path.slice("/agent-tools/".length));
        }

        if (path === "/auth/handoff") {
          const token = auth.takeHandoff(url.searchParams.get("code") ?? "");
          const next = url.searchParams.get("next") ?? "/";
          const location = next.startsWith("/") && !next.startsWith("//") ? next : "/";
          if (!token) return new Response(null, { status: 302, headers: { location } });
          return new Response(null, { status: 302, headers: { location, "set-cookie": sessionCookie(token, url.protocol === "https:") } });
        }
        if (path === "/api/desktop" && req.method === "GET")
          return Response.json({ app: "atac", version: updates.version, desktopSignIn: 1 }, { headers: { "access-control-allow-origin": "*" } });
        if (path === "/auth/desktop") {
          if (!authLimiter.allow(ip)) return error("Too many attempts", 429);
          let token: string;
          try {
            token = auth.takeDesktopCode(url.searchParams.get("code") ?? "", url.searchParams.get("verifier") ?? "");
          } catch {
            return new Response(null, { status: 302, headers: { location: "/" } });
          }
          const secure = url.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https" || !!opts.origins?.[0]?.startsWith("https:");
          return new Response(null, { status: 302, headers: { location: "/", "set-cookie": sessionCookie(token, secure) } });
        }
        if (path === "/auth/local") {
          if (!authLimiter.allow(ip)) return error("Too many attempts", 429);
          const token = auth.localLogin(url.searchParams.get("token") ?? "");
          return new Response(null, { status: 302, headers: { location: "/", "set-cookie": sessionCookie(token, false) } });
        }

        const authed = auth.isValidSession(sessionToken(req));
        if (path === "/ws") {
          if (!authed) return error("Sign in first", 401);
          if (!trustedOrigin(req)) return error("Origin not allowed", 403);
          const data: WsData = { kind: "app", unsubscribes: new Map(), stopTask: () => {}, stopAgents: () => {}, active: false };
          return server.upgrade(req, { data }) ? undefined : error("Upgrade failed", 400);
        }
        if (path === "/ws/terminal") {
          if (!authed) return error("Sign in first", 401);
          if (!trustedOrigin(req)) return error("Origin not allowed", 403);
          const taskId = url.searchParams.get("task") ?? "";
          const termId = url.searchParams.get("term") ?? "";
          if (!/^\w+$/.test(taskId) || !/^\w+$/.test(termId)) return error("Not found", 404);
          if (taskId !== AGENT_SETUP) tasks.getTask(taskId);
          const size = (name: string, fallback: number) => Number(url.searchParams.get(name)) || fallback;
          const data: WsData = { kind: "terminal", taskId, termId, cols: size("cols", 80), rows: size("rows", 24) };
          return server.upgrade(req, { data }) ? undefined : error("Upgrade failed", 400);
        }
        if (path.startsWith("/api/")) {
          if (!authed) return error("Sign in first", 401);
          if (req.method !== "GET") {
            const origin = trustedOrigin(req);
            if (!origin) return error("Origin not allowed", 403);
            previews.lastUserOrigin = new URL(origin);
          }
          // Loading a Whisper model and transcribing on a server CPU often takes longer than Bun's 10-second idle
          // limit, which drops the request mid-transcription.
          if (path === "/api/dictation/transcribe") server.timeout(req, 0);
          return await handleApi(req, url);
        }
        return serveStatic(path);
      } catch (e) {
        if (e instanceof AuthError) return error(e.message, 401);
        if (e instanceof UserError || e instanceof GitError || e instanceof PreviewError) return error(e.message, 400);
        console.error(e);
        return error("Internal error", 500);
      }
    },
    websocket: {
      // History pages are JSON that deflates to a fifth of its size; browsers negotiate this through Caddy and Tailscale.
      perMessageDeflate: true,
      open(ws) {
        if (ws.data.kind === "preview") return previewSocket.open(ws as ServerWebSocket<PreviewWsData>);
        if (ws.data.kind === "terminal") return terminals.attach(ws.data.taskId, ws.data.termId, ws, ws.data.cols, ws.data.rows);
        const data = ws.data;
        appSockets.add(data);
        data.stopTask = tasks.subscribe({ onEvent() {}, onTask: (task) => send(ws, { type: "task", task }), onRemove: (taskId) => send(ws, { type: "task_removed", taskId }) });
        data.stopAgents = agents.subscribe(() => send(ws, { type: "agents", agents: agents.list() }));
      },
      message(ws, raw) {
        if (ws.data.kind === "preview") return previewSocket.message(ws as ServerWebSocket<PreviewWsData>, raw);
        if (ws.data.kind === "terminal") {
          const t = ws.data;
          if (typeof raw !== "string") return terminals.input(t.taskId, t.termId, raw);
          let msg: TerminalClientMessage;
          try {
            msg = JSON.parse(raw);
          } catch {
            return;
          }
          if (msg.type === "resize") {
            t.cols = msg.cols;
            t.rows = msg.rows;
            terminals.resize(t.taskId, t.termId, msg.cols, msg.rows);
          } else if (msg.type === "restart") {
            terminals.detach(t.taskId, t.termId, ws);
            terminals.attach(t.taskId, t.termId, ws, t.cols, t.rows);
          }
          return;
        }
        const data = ws.data;
        let msg: ClientMessage;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.type === "subscribe") {
          data.unsubscribes.get(msg.taskId)?.();
          const taskId = msg.taskId;
          // A reconnect catches up on what it missed, unless it missed more than a page: then it starts over from the newest page.
          const missed = msg.after > 0 ? historyPage(tasks, taskId, { after: msg.after }) : null;
          if (missed && missed.before === null) send(ws, { type: "catchup", taskId, events: missed.events }, true);
          else send(ws, { type: "history", taskId, ...historyPage(tasks, taskId) }, true);
          const stop = tasks.subscribe({
            onEvent(id, event) {
              const shown = id === taskId && forClient(taskId, event);
              if (shown) send(ws, { type: "event", taskId, event: shown });
            },
            onTask() {},
          });
          data.unsubscribes.set(taskId, stop);
        } else if (msg.type === "unsubscribe") {
          data.unsubscribes.get(msg.taskId)?.();
          data.unsubscribes.delete(msg.taskId);
        } else if (msg.type === "presence") {
          data.active = msg.active === true;
        }
      },
      close(ws, code, reason) {
        if (ws.data.kind === "preview") return previewSocket.close(ws as ServerWebSocket<PreviewWsData>, code, reason);
        if (ws.data.kind === "terminal") return terminals.detach(ws.data.taskId, ws.data.termId, ws);
        appSockets.delete(ws.data);
        ws.data.stopTask();
        ws.data.stopAgents();
        for (const stop of ws.data.unsubscribes.values()) stop();
      },
    },
  });

  previews.serverPort = server.port!;
  previewDomain.start();

  return {
    server,
    auth,
    tasks,
    previews,
    previewShares,
    previewDomain,
    push,
    github,
    stop() {
      updates.stop();
      terminals.shutdown();
      tasks.shutdown();
      previews.shutdown();
      previewDomain.stop();
      dictation.shutdown();
      server.stop(true);
      db.close();
    },
  };
}

/** Compress only the bulky messages: deflating every streamed chunk costs more CPU than the bytes it saves. */
function send(ws: ServerWebSocket<WsData>, msg: ServerMessage, compress = false) {
  ws.send(JSON.stringify(msg), compress);
}

/** Behind Tailscale or a reverse proxy the request comes from localhost, but the browser's Origin keeps the name the user typed. */
const browserIsRemote = (req: Request, url: URL) =>
  !/^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/i.test(new URL(req.headers.get("origin") ?? url.origin).hostname);
