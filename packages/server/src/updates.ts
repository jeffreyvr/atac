import type { Database } from "bun:sqlite";
import type { InstallKind, UpdateChannel, UpdateState } from "@atac/shared";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../../package.json" with { type: "json" };
import { UserError } from "./errors.ts";
import type { TaskManager } from "./tasks.ts";

const REPO = process.env.ATAC_UPDATE_REPO ?? "jeffreyvr/atac";
const API = process.env.ATAC_UPDATE_API ?? "https://api.github.com";
const DAY = 24 * 3600_000;
const BUSY = ["running", "waiting"];

type Run = (cmd: string[], cwd: string) => Promise<{ code: number; out: string }>;
type Latest = NonNullable<UpdateState["latest"]>;
type Marker = { from: string; to: string; fromVersion: string; toVersion: string; at: number };

const defaultRun: Run = async (cmd, cwd) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out: (out + err).trim() };
};

export function newer(a: string, b: string) {
  const parse = (v: string) => v.replace(/^v/, "").split(/[.-]/).slice(0, 3).map((n) => Number(n) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

export class Updater {
  private latest: Latest | null = null;
  /** The release's tag as GitHub names it, like 0.2.1; older releases had a v in front. */
  private tag: string | null = null;
  private available = false;
  private checkedAt: number | null = null;
  private checkError: string | null = null;
  private status: UpdateState["status"] = "idle";
  private step: string | null = null;
  private error: string | null = null;
  private stopWaiting: (() => void) | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  readonly version: string;
  private commit: string | null;

  constructor(
    private db: Database,
    private dataDir: string,
    private tasks: TaskManager,
    private opts: {
      appDir: string;
      install: InstallKind;
      fetch?: typeof globalThis.fetch;
      run?: Run;
      exit?: (code: number) => void;
      autoCheck?: boolean;
    },
  ) {
    const manifest = join(opts.appDir, "package.json");
    this.version = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).version : VERSION;
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: opts.appDir, stdout: "pipe", stderr: "ignore" });
    this.commit = head.exitCode === 0 ? head.stdout.toString().trim() : null;
    this.settleLastUpdate();
    if (opts.autoCheck !== false) {
      const check = () => void this.check().catch(() => {});
      this.timers.push(setTimeout(check, 15_000), setInterval(check, DAY));
      for (const t of this.timers) (t as { unref?(): void }).unref?.();
    }
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.stopWaiting?.();
  }

  private get run() {
    return this.opts.run ?? defaultRun;
  }

  private setting<T>(key: string): T | null {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? (JSON.parse(row.value) as T) : null;
  }

  private saveSetting(key: string, value: unknown) {
    this.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, JSON.stringify(value)]);
  }

  get channel(): UpdateChannel {
    if (this.opts.install === "desktop") return "stable";
    return this.setting<UpdateChannel>("update_channel") ?? (process.env.ATAC_CHANNEL === "main" ? "main" : "stable");
  }

  state(): UpdateState {
    return {
      version: this.version,
      commit: this.commit,
      channel: this.channel,
      install: this.opts.install,
      latest: this.latest,
      available: this.available,
      checkedAt: this.checkedAt,
      checkError: this.checkError,
      status: this.status,
      step: this.step,
      error: this.error,
      last: this.setting("update_last"),
    };
  }

  async setChannel(channel: unknown): Promise<UpdateState> {
    if (channel !== "stable" && channel !== "main") throw new UserError("Pick stable or main");
    if (this.opts.install === "desktop" && channel === "main") throw new UserError("The Mac app gets releases only. Run ATAC from a checkout to follow main.");
    this.saveSetting("update_channel", channel);
    await this.check().catch(() => {});
    return this.state();
  }

  private async github<T>(path: string): Promise<{ status: number; body: T }> {
    const res = await (this.opts.fetch ?? fetch)(`${API}/repos/${REPO}${path}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "atac" },
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as T };
  }

  async check(): Promise<UpdateState> {
    try {
      if (this.channel === "stable") {
        const { status, body } = await this.github<{ tag_name: string; body: string | null; html_url: string; assets?: { name: string; browser_download_url: string }[] }>(
          "/releases/latest",
        );
        if (status === 404) [this.latest, this.available] = [null, false];
        else if (status !== 200) throw new Error(`GitHub answered ${status}`);
        else {
          const download = body.assets?.find((a) => a.name.endsWith(".dmg"))?.browser_download_url ?? null;
          this.tag = body.tag_name;
          this.latest = { version: body.tag_name.replace(/^v/, ""), notes: body.body ?? "", url: body.html_url, download };
          this.available = newer(this.latest.version, this.version);
        }
      } else {
        if (!this.commit) throw new Error("ATAC isn't a git checkout, so it can't follow main");
        const { status, body } = await this.github<{ ahead_by: number; html_url: string; commits: { sha: string; commit: { message: string } }[] }>(
          `/compare/${this.commit}...main`,
        );
        if (status !== 200) throw new Error(`GitHub answered ${status}`);
        const last = body.commits.at(-1);
        this.available = body.ahead_by > 0;
        this.latest = last
          ? {
              version: last.sha.slice(0, 7),
              url: body.html_url,
              download: null,
              notes: body.commits
                .slice(-20)
                .reverse()
                .map((c) => `- ${c.commit.message.split("\n")[0]}`)
                .join("\n"),
            }
          : null;
      }
      this.checkError = null;
    } catch (e) {
      this.checkError = e instanceof Error ? e.message : String(e);
    }
    this.checkedAt = Date.now();
    return this.state();
  }

  start(): UpdateState {
    if (this.opts.install === "checkout") throw new UserError("This ATAC runs from a checkout you manage. Update it with git pull and bun run build.");
    if (this.opts.install === "desktop") throw new UserError("The Mac app updates itself. Choose ATAC › Check for Updates… in the menu bar.");
    if (!this.available || !this.latest) throw new UserError("ATAC is up to date");
    if (this.status === "updating" || this.status === "restarting" || this.status === "waiting") return this.state();
    this.error = null;
    if (!this.busy()) {
      void this.perform();
      return this.state();
    }
    this.status = "waiting";
    const unsubscribe = this.tasks.subscribe({
      onEvent() {},
      onTask: () => {
        if (this.status === "waiting" && !this.busy()) {
          this.stopWaiting?.();
          void this.perform();
        }
      },
    });
    this.stopWaiting = () => {
      unsubscribe();
      this.stopWaiting = null;
    };
    return this.state();
  }

  cancel(): UpdateState {
    if (this.status === "waiting") {
      this.stopWaiting?.();
      this.status = "idle";
    }
    return this.state();
  }

  private busy() {
    return this.tasks.listTasks().some((t) => BUSY.includes(t.status));
  }

  private async sh(step: string, cmd: string[]) {
    this.step = step;
    const { code, out } = await this.run(cmd, this.opts.appDir);
    if (code !== 0) throw new Error(`${step} failed: ${out.split("\n").slice(-3).join(" ")}`);
    return out;
  }

  private async perform() {
    const latest = this.latest!;
    const from = this.commit!;
    this.status = "updating";
    try {
      await this.sh("Downloading", ["git", "fetch", "-q", "--force", "--tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
      const ref = this.channel === "stable" ? await this.releaseRef(latest.version) : "refs/remotes/origin/main";
      await this.sh(`Switching to ${latest.version}`, ["git", "checkout", "-q", "--force", ref]);
      const to = (await this.sh("Switching", ["git", "rev-parse", "HEAD"])).trim();
      await this.build();
      this.step = "Saving a copy of your data";
      const backup = join(this.dataDir, "atac.db.pre-update");
      rmSync(backup, { force: true });
      this.db.run(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
      const toVersion = JSON.parse(readFileSync(join(this.opts.appDir, "package.json"), "utf8")).version;
      const marker: Marker = { from, to, fromVersion: this.version, toVersion: this.channel === "main" ? to.slice(0, 7) : toVersion, at: Date.now() };
      writeFileSync(join(this.dataDir, "update.json"), JSON.stringify(marker));
      rmSync(join(this.dataDir, "update.json.attempts"), { force: true });
      this.status = "restarting";
      this.step = "Restarting";
      setTimeout(() => (this.opts.exit ?? process.exit)(EXIT_TO_RESTART), SHOW_RESTARTING_MS);
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.step = "Going back to the version you had";
      await this.run(["git", "checkout", "-q", "--force", from], this.opts.appDir);
      await this.build().catch(() => {});
      this.status = "failed";
      this.step = null;
    }
  }

  /** Release tags are named 0.2.1, but early ones were v0.1.0, so take whichever exists. */
  private async releaseRef(version: string) {
    for (const tag of new Set([this.tag, version, `v${version}`])) {
      if (!tag) continue;
      const { code } = await this.run(["git", "rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`], this.opts.appDir);
      if (code === 0) return `refs/tags/${tag}`;
    }
    throw new Error(`Couldn't find the tag for release ${version}`);
  }

  private async build() {
    const bun = process.execPath;
    const install = await this.run([bun, "install", "--frozen-lockfile"], this.opts.appDir);
    if (install.code !== 0) await this.sh("Installing packages", [bun, "install"]);
    await this.sh("Building the web app", [bun, "run", "build"]);
  }

  private settleLastUpdate() {
    const read = (file: string) => {
      try {
        return JSON.parse(readFileSync(join(this.dataDir, file), "utf8")) as Marker;
      } catch {
        return null;
      }
    };
    const rolledBack = read("update-rolled-back.json");
    if (rolledBack) {
      this.saveSetting("update_last", { from: rolledBack.fromVersion, to: rolledBack.toVersion, result: "rolled-back", at: rolledBack.at });
      rmSync(join(this.dataDir, "update-rolled-back.json"), { force: true });
    }
    const pending = read("update.json");
    if (!pending) return;
    const confirm = () => {
      rmSync(join(this.dataDir, "update.json"), { force: true });
      rmSync(join(this.dataDir, "update.json.attempts"), { force: true });
      this.saveSetting("update_last", { from: pending.fromVersion, to: pending.toVersion, result: "updated", at: pending.at });
    };
    if (this.opts.autoCheck === false) confirm();
    else {
      const t = setTimeout(confirm, 20_000);
      (t as { unref?(): void }).unref?.();
      this.timers.push(t);
    }
  }
}

export const VERSION: string = pkg.version;
const EXIT_TO_RESTART = 75;
const SHOW_RESTARTING_MS = 500;
export const appDir = join(import.meta.dir, "../../..");
export const installKind = (): InstallKind =>
  process.env.ATAC_DESKTOP === "1" ? "desktop" : process.env.ATAC_SUPERVISED === "1" && existsSync(join(appDir, ".git")) ? "service" : "checkout";
