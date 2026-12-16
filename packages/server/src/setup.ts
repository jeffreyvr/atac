import type { Database } from "bun:sqlite";
import type { GitIdentity, SetupCheck } from "@atac/shared";
import type { AgentStore } from "./agents.ts";
import { UserError } from "./errors.ts";
import { setIdentity } from "./git.ts";
import type { GitHub } from "./github.ts";
import type { PreviewManager } from "./previews.ts";

const IDENTITY_TTL_MS = 60_000;

export class Setup {
  private cached: { at: number; token: string | null; value: Promise<GitIdentity> } | null = null;

  constructor(
    private db: Database,
    private agents: AgentStore,
    private github: GitHub,
    private previews: PreviewManager,
  ) {
    setIdentity(() => this.identity());
    github.onConnect = () => void (this.cached = null);
  }

  async identity(): Promise<GitIdentity> {
    const token = await this.github.token();
    if (this.cached?.token !== token || Date.now() - this.cached.at > IDENTITY_TTL_MS) this.cached = { at: Date.now(), token, value: this.resolve() };
    return this.cached.value;
  }

  private async resolve(): Promise<GitIdentity> {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("git_identity");
    if (row) return { ...(JSON.parse(row.value) as { name: string; email: string }), source: "saved" };
    const user = await this.github.account();
    if (user) return { name: user.name || user.login, email: `${user.id}+${user.login}@users.noreply.github.com`, source: "github" };
    const [name, email] = await Promise.all([gitConfig("user.name"), gitConfig("user.email")]);
    if (name && email) return { name, email, source: "git" };
    return { name: "ATAC", email: "atac@localhost", source: "default" };
  }

  async setIdentity(input: { name?: unknown; email?: unknown }): Promise<GitIdentity> {
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 100) : "";
    const email = typeof input.email === "string" ? input.email.trim().slice(0, 200) : "";
    if (!name && !email) {
      this.db.run("DELETE FROM settings WHERE key = 'git_identity'");
      this.cached = null;
      return this.identity();
    }
    if (!name || /[\n<>]/.test(name)) throw new UserError("Enter a name");
    if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) throw new UserError("Enter an email address");
    this.db.run("INSERT INTO settings (key, value) VALUES ('git_identity', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify({ name, email })]);
    this.cached = null;
    return this.identity();
  }

  async checks(origin: URL): Promise<SetupCheck[]> {
    const runnable = this.agents.list().filter((a) => a.command);
    const github = await this.github.state();
    const docker = await this.previews.checkDocker();
    const secure = origin.protocol === "https:" || /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|([\w-]+\.)*localhost)$/.test(origin.hostname);
    return [
      {
        id: "agent",
        ok: runnable.length > 0,
        required: true,
        title: "Add a coding agent",
        detail: runnable.length ? `${runnable.map((a) => a.name).join(", ")}` : "Pick the agent you have a subscription for, then sign in to it.",
      },
      {
        id: "github",
        ok: github.connected,
        required: false,
        title: "Connect GitHub",
        detail: github.connected ? `Signed in as ${github.login ?? "you"}` : "To clone your repositories, push branches, and open pull requests.",
      },
      {
        id: "docker",
        ok: !docker,
        required: false,
        title: "Docker for previews",
        detail: docker ? `${docker} Run ATAC's installer again to add it.` : "Tasks can run a preview of your app.",
      },
      {
        id: "https",
        ok: secure,
        required: false,
        title: "Reach ATAC over https",
        detail: secure ? "Passkeys and notifications work here." : "Passkeys, notifications, and the clipboard need https. Run the installer with a domain, or use tailscale serve.",
      },
    ];
  }
}

async function gitConfig(key: string): Promise<string> {
  const proc = Bun.spawn(["git", "config", "--global", "--get", key], { stdout: "pipe", stderr: "ignore" });
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return out.trim();
}
