import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "./errors.ts";

const CHROME_IMAGE = "zenika/alpine-chrome:124";
const LOAD_TIMEOUT_MS = 30_000;
const QUIET_MS = 500;
const SETTLE_MAX_MS = 5_000;
const MAX_PROBLEMS = 30;

export const INSTALL_DEPS_HINT = "Install its system libraries with `sudo npx playwright install-deps chromium`, or set ATAC_CHROME to a Chrome that runs.";

function candidates(): string[] {
  return [
    process.env.ATAC_CHROME,
    ...["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"].map((b) => Bun.which(b)),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ...downloaded(join(homedir(), ".cache/ms-playwright"), (d) => [
      join(d, "chrome-linux/chrome"),
      join(d, "chrome-linux64/chrome"),
      join(d, "chrome-headless-shell-linux64/chrome-headless-shell"),
    ]),
    ...downloaded(join(homedir(), ".agent-browser/browsers"), (d) => [join(d, "chrome")]),
  ].filter((c): c is string => !!c && existsSync(c));
}

function downloaded(root: string, paths: (dir: string) => string[]): string[] {
  try {
    return readdirSync(root)
      .sort()
      .reverse()
      .flatMap((d) => paths(join(root, d)));
  } catch {
    return [];
  }
}

const startupErrors = new Map<string, string | null>();

function startupError(path: string): string | null {
  if (!startupErrors.has(path)) {
    const r = Bun.spawnSync([path, "--version"], { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
    startupErrors.set(path, r.exitCode === 0 ? null : (r.stderr.toString() || r.stdout.toString()).trim().split("\n").pop() || `exit ${r.exitCode}`);
  }
  return startupErrors.get(path)!;
}

export function chromeStatus(): { path: string | null; broken: { path: string; error: string }[] } {
  const broken: { path: string; error: string }[] = [];
  for (const path of candidates()) {
    const error = startupError(path);
    if (!error) return { path, broken };
    broken.push({ path, error });
  }
  return { path: null, broken };
}

export type Capture = {
  png: Uint8Array;
  console: string[];
  failedRequests: string[];
};

type Cookie = { name: string; value: string };
type Target = { local: string; container: { network: string; url: string } | null; width: number; height: number; cookie?: Cookie };

export async function captureScreenshot(target: Target): Promise<Capture> {
  const chrome = chromeStatus();
  if (chrome.path) return withLocalChrome(chrome.path, target);
  if (!target.container) {
    const why = chrome.broken.length ? `Chrome at ${chrome.broken[0]!.path} doesn't start: ${chrome.broken[0]!.error}. ${INSTALL_DEPS_HINT}` : "No Chrome is installed on the ATAC server.";
    throw new UserError(`${why} The preview isn't on a Docker network ATAC can join either, so there is no fallback.`);
  }
  return withDockerChrome(target.container, target);
}

// The image's entrypoint adds --headless; --headless=new would ignore --remote-debugging-address, leaving DevTools unreachable from outside.
const chromeFlags = ["--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage"];

async function withLocalChrome(path: string, target: Target): Promise<Capture> {
  const dir = mkdtempSync(join(tmpdir(), "atac-shot-"));
  // Chrome refuses its sandbox as root, which is common in containers and on servers.
  const sandbox = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
  const proc = Bun.spawn([path, ...sandbox, "--headless=new", ...chromeFlags, `--user-data-dir=${dir}`, "--remote-debugging-port=0", "about:blank"], { stdout: "ignore", stderr: "pipe" });
  try {
    const portFile = join(dir, "DevToolsActivePort");
    for (let end = Date.now() + 15_000; !existsSync(portFile) || !readFileSync(portFile, "utf8").includes("\n"); await Bun.sleep(100)) {
      if (proc.exitCode !== null || Date.now() > end) {
        const err = (await new Response(proc.stderr).text().catch(() => "")).trim().split("\n").slice(-3).join(" ");
        throw new UserError(`Chrome at ${path} didn't start${err ? `: ${err}` : ""}`);
      }
    }
    const port = readFileSync(portFile, "utf8").split("\n")[0]!.trim();
    return await captureVia(`127.0.0.1:${port}`, target.local, target.width, target.height, target.cookie);
  } finally {
    proc.kill();
    await proc.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withDockerChrome(container: { network: string; url: string }, target: Target): Promise<Capture> {
  // On the host's network a container can't publish ports, so DevTools listens on a free port of this machine.
  const hostPort = container.network === "host" ? freePort() : 0;
  const network = hostPort
    ? ["--network", "host", CHROME_IMAGE, "--remote-debugging-address=127.0.0.1", `--remote-debugging-port=${hostPort}`]
    : ["--network", container.network, "-p", "127.0.0.1::9222", CHROME_IMAGE, "--remote-debugging-address=0.0.0.0", "--remote-debugging-port=9222"];
  const started = Bun.spawnSync(
    ["docker", "run", "--rm", "-d", ...network, "--no-sandbox", ...chromeFlags, "about:blank"],
    { stdout: "pipe", stderr: "pipe", timeout: 180_000 },
  );
  const id = started.stdout.toString().trim();
  if (started.exitCode !== 0 || !id)
    throw new UserError(`The Chrome container didn't start: ${started.stderr.toString().trim().split("\n").pop()}. Install Chrome or Chromium on the ATAC server, or set ATAC_CHROME.`);
  try {
    const port = hostPort ? `127.0.0.1:${hostPort}` : Bun.spawnSync(["docker", "port", id, "9222/tcp"], { stdout: "pipe" }).stdout.toString().trim().split("\n")[0]!;
    return await captureVia(port.replace(/^0\.0\.0\.0:/, "127.0.0.1:"), container.url, target.width, target.height, target.cookie);
  } finally {
    Bun.spawn(["docker", "rm", "-f", id], { stdout: "ignore", stderr: "ignore" });
  }
}

async function waitForNetworkQuiet(quiet: () => boolean) {
  for (const end = Date.now() + SETTLE_MAX_MS; Date.now() < end && !quiet(); ) await Bun.sleep(100);
}

function freePort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  probe.stop(true);
  return port;
}

export async function captureVia(devtools: string, url: string, width: number, height: number, cookie?: Cookie): Promise<Capture> {
  let page: { webSocketDebuggerUrl: string } | undefined;
  for (let end = Date.now() + 15_000; !page; await Bun.sleep(200)) {
    try {
      const targets = (await (await fetch(`http://${devtools}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      page = targets.find((t) => t.type === "page");
    } catch {}
    if (!page && Date.now() > end) throw new UserError("Chrome's DevTools didn't answer");
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${devtools}`));
  const cdp = new Cdp(ws);
  try {
    await cdp.opened;
    const consoleLines: string[] = [];
    const failed: string[] = [];
    const urls = new Map<string, string>();
    const inflight = new Set<string>();
    let lastActivity = Date.now();
    const note = (list: string[], line: string) => list.length < MAX_PROBLEMS && !list.includes(line) && list.push(line);

    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (!["error", "warning", "assert"].includes(p.type)) return;
      const text = (p.args ?? []).map((a: any) => a.value ?? a.description ?? a.type).join(" ");
      note(consoleLines, `console.${p.type === "warning" ? "warn" : p.type}: ${text}`);
    });
    cdp.on("Runtime.exceptionThrown", (p) => note(consoleLines, `Uncaught ${p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text}`));
    cdp.on("Log.entryAdded", (p) => {
      if (p.entry.url && new URL(p.entry.url).pathname === "/favicon.ico") return;
      if (p.entry.level === "error" || p.entry.level === "warning") note(consoleLines, `${p.entry.level}: ${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ""}`);
    });
    cdp.on("Network.requestWillBeSent", (p) => {
      urls.set(p.requestId, p.request.url);
      inflight.add(p.requestId);
      lastActivity = Date.now();
    });
    cdp.on("Network.responseReceived", (p) => {
      // Chrome asks for a favicon on its own; most apps don't have one.
      if (p.response.status >= 400 && new URL(p.response.url).pathname !== "/favicon.ico") note(failed, `HTTP ${p.response.status} ${p.response.url}`);
    });
    cdp.on("Network.loadingFinished", (p) => (inflight.delete(p.requestId), (lastActivity = Date.now())));
    cdp.on("Network.loadingFailed", (p) => {
      inflight.delete(p.requestId);
      lastActivity = Date.now();
      if (p.canceled && !p.blockedReason) return;
      note(failed, `${p.blockedReason ? `blocked (${p.blockedReason})` : p.errorText} ${urls.get(p.requestId) ?? p.requestId}`);
    });

    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map((m) => cdp.send(m)));
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    if (cookie) await cdp.send("Network.setCookie", { ...cookie, url, httpOnly: true });
    const loaded = cdp.next("Page.loadEventFired", LOAD_TIMEOUT_MS);
    loaded.catch(() => {});
    const nav = await cdp.send("Page.navigate", { url });
    if (nav.errorText) throw new UserError(`Chrome couldn't open ${url}: ${nav.errorText}`);
    await loaded;
    await waitForNetworkQuiet(() => inflight.size === 0 && Date.now() - lastActivity >= QUIET_MS);
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    return { png: Buffer.from(shot.data, "base64"), console: consoleLines, failedRequests: failed };
  } finally {
    ws.close();
  }
}

class Cdp {
  private id = 0;
  private calls = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  private handlers = new Map<string, ((params: any) => void)[]>();
  opened: Promise<void>;

  constructor(private ws: WebSocket) {
    this.opened = new Promise((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new UserError("Couldn't connect to Chrome's DevTools"));
    });
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.id !== undefined) {
        const call = this.calls.get(msg.id);
        this.calls.delete(msg.id);
        if (msg.error) call?.reject(new UserError(`Chrome: ${msg.error.message}`));
        else call?.resolve(msg.result);
      } else for (const h of this.handlers.get(msg.method) ?? []) h(msg.params);
    };
    ws.onclose = () => {
      for (const c of this.calls.values()) c.reject(new UserError("Chrome closed its DevTools connection"));
      this.calls.clear();
    };
  }

  send(method: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, handler: (params: any) => void) {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), handler]);
  }

  next(method: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new UserError(`The page didn't finish loading within ${timeoutMs / 1000} seconds`)), timeoutMs);
      this.on(method, () => (clearTimeout(timer), resolve()));
    });
  }
}
