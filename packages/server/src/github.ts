import type { Database } from "bun:sqlite";
import type { GitHubRepo, GitHubState } from "@atac/shared";
import { UserError } from "./errors.ts";

const BUILT_IN_CLIENT_ID = "Ov23li0Fi0F7OWglHqcz";
const SCOPES = "repo read:org workflow";
const ORG_LIST_TTL_MS = 10_000;
/** How SSH remotes on github.com start; with a token, git reaches them over https instead. */
const SSH_PREFIXES = ["git@github.com:", "ssh://git@github.com/"];

export type GitHubUser = { login: string; id: number; name: string | null };
type Saved = { token?: string; login?: string; clientId?: string; /** Whether task agents get the token; on unless turned off. */ shareWithAgents?: boolean };
type Pending = { deviceCode: string; userCode: string; verificationUri: string; expiresAt: number; interval: number; error: string | null };

export class GitHub {
  private pending: Pending | null = null;
  private ghLogin: { at: number; value: Promise<{ token: string; login: string } | null> } | null = null;
  private me: { at: number; token: string; value: Promise<GitHubUser | null> } | null = null;
  private orgList: { at: number; token: string; value: Promise<string[] | null> } | null = null;

  constructor(
    private db: Database,
    public fetch: typeof globalThis.fetch = globalThis.fetch,
    public ghToken: () => Promise<string | null> = ghCliToken,
  ) {}

  private saved(): Saved {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("github");
    return row ? JSON.parse(row.value) : {};
  }

  private save(s: Saved) {
    this.db.run("INSERT INTO settings (key, value) VALUES ('github', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(s)]);
  }

  private clientId(s = this.saved()) {
    return process.env.ATAC_GITHUB_CLIENT_ID || s.clientId || BUILT_IN_CLIENT_ID;
  }

  private gh() {
    if (!this.ghLogin || Date.now() - this.ghLogin.at > 60_000)
      this.ghLogin = {
        at: Date.now(),
        value: this.ghToken().then(async (token) => (token ? { token, login: (await this.user(token).catch(() => null))?.login ?? "" } : null)),
      };
    return this.ghLogin.value;
  }

  async token(): Promise<string | null> {
    return this.saved().token ?? (await this.gh())?.token ?? null;
  }

  async account(): Promise<GitHubUser | null> {
    const token = await this.token();
    if (!token) return null;
    if (this.me?.token !== token || Date.now() - this.me.at > 60_000) this.me = { at: Date.now(), token, value: this.user(token).catch(() => null) };
    return this.me.value;
  }

  async state(): Promise<GitHubState> {
    const s = this.saved();
    const pending = this.pending && this.pending.expiresAt > Date.now() ? this.pending : null;
    const gh = s.token ? null : await this.gh();
    return {
      connected: !!(s.token || gh),
      source: s.token ? "atac" : gh ? "gh" : null,
      login: s.login ?? gh?.login ?? null,
      shareWithAgents: s.shareWithAgents !== false,
      clientId: this.clientId(s) ? (process.env.ATAC_GITHUB_CLIENT_ID ? "env" : s.clientId ? "saved" : "built-in") : null,
      device: pending && { userCode: pending.userCode, verificationUri: pending.verificationUri, expiresAt: pending.expiresAt, error: pending.error },
      orgs: await this.orgs(s.token ?? gh?.token ?? null),
      oauthAppAccessUrl: s.token ? `https://github.com/settings/connections/applications/${encodeURIComponent(this.clientId(s))}` : null,
    };
  }

  private orgs(token: string | null): Promise<string[] | null> {
    if (!token) return Promise.resolve(null);
    if (this.orgList?.token !== token || Date.now() - this.orgList.at > ORG_LIST_TTL_MS)
      this.orgList = {
        at: Date.now(),
        token,
        value: this.api<{ login: string }[]>("/user/orgs?per_page=100", token)
          .then((list) => (Array.isArray(list) ? list.map((o) => o.login).sort((a, b) => a.localeCompare(b)) : null))
          .catch(() => null),
      };
    return this.orgList.value;
  }

  setClientId(value: unknown) {
    const id = typeof value === "string" ? value.trim() : "";
    if (id && !/^[\w.-]{8,64}$/.test(id)) throw new UserError("That doesn't look like a GitHub OAuth app client ID");
    this.save({ ...this.saved(), clientId: id || undefined });
  }

  setShareWithAgents(on: unknown) {
    this.save({ ...this.saved(), shareWithAgents: on === true });
  }

  async agentEnv(base: Record<string, string | undefined> = process.env): Promise<Record<string, string>> {
    if (this.saved().shareWithAgents === false) return {};
    const token = await this.token();
    if (!token) return {};
    // GIT_CONFIG_COUNT adds config entries through the environment; keep any already set.
    const entries: [string, string][] = [
      ["credential.https://github.com.helper", '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GH_TOKEN"; }; f'],
      // SSH remotes go over https too, so they work without an SSH key on the server.
      ...SSH_PREFIXES.map((p): [string, string] => ["url.https://github.com/.insteadOf", p]),
    ];
    const n = Number(base.GIT_CONFIG_COUNT) || 0;
    const env: Record<string, string> = { GH_TOKEN: token, GIT_CONFIG_COUNT: String(n + entries.length) };
    entries.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${n + i}`] = key;
      env[`GIT_CONFIG_VALUE_${n + i}`] = value;
    });
    return env;
  }

  async startDeviceFlow(): Promise<GitHubState> {
    const clientId = this.clientId();
    if (!clientId) throw new UserError("Add your GitHub OAuth app's client ID first");
    const res = await this.fetch("https://github.com/login/device/code", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: clientId, scope: SCOPES }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok || !data.device_code)
      throw new UserError(
        data.error === "device_flow_disabled"
          ? "Turn on Device Flow in the OAuth app's settings on GitHub"
          : `GitHub refused the sign-in: ${data.error_description ?? data.error ?? res.status}`,
      );
    const pending: Pending = {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresAt: Date.now() + Number(data.expires_in ?? 900) * 1000,
      interval: Number(data.interval ?? 5),
      error: null,
    };
    this.pending = pending;
    void this.poll(pending, clientId);
    return this.state();
  }

  cancelDeviceFlow() {
    this.pending = null;
  }

  private async poll(p: Pending, clientId: string) {
    while (this.pending === p && Date.now() < p.expiresAt) {
      await Bun.sleep(p.interval * 1000);
      if (this.pending !== p) return;
      const res = await this.fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ client_id: clientId, device_code: p.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }),
      }).catch(() => null);
      const data = ((await res?.json().catch(() => null)) ?? {}) as Record<string, any>;
      if (data.access_token) {
        const user = await this.user(data.access_token).catch(() => null);
        this.save({ ...this.saved(), token: data.access_token, login: user?.login });
        this.pending = null;
        if (user) this.onConnect?.(user);
        return;
      }
      if (data.error === "slow_down") p.interval += 5;
      else if (data.error === "access_denied") return void (p.error = "The sign-in was cancelled on GitHub.");
      else if (data.error === "expired_token") return void (p.error = "The code expired. Start again.");
    }
  }

  disconnect() {
    const { clientId, shareWithAgents } = this.saved();
    this.save({ clientId, shareWithAgents });
    this.pending = null;
  }

  private async api<T>(path: string, token?: string | null): Promise<T> {
    const auth = token ?? (await this.token());
    if (!auth) throw new UserError("Connect GitHub first");
    const res = await this.fetch(`https://api.github.com${path}`, {
      headers: { authorization: `Bearer ${auth}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "atac" },
    });
    if (res.status === 401) throw new UserError("GitHub no longer accepts ATAC's sign-in. Connect GitHub again.");
    if (!res.ok) throw new UserError(`GitHub answered ${res.status}`);
    return (await res.json()) as T;
  }

  private user(token: string) {
    return this.api<GitHubUser>("/user", token);
  }

  onConnect?: (user: GitHubUser) => void;

  async createRepo(name: string, isPrivate: boolean): Promise<string> {
    const token = await this.token();
    if (!token) throw new UserError("Connect GitHub first");
    const res = await this.fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "atac" },
      body: JSON.stringify({ name, private: isPrivate, auto_init: false }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.status === 422) throw new UserError(`You already have a repository named ${name} on GitHub`);
    if (!res.ok) throw new UserError(`GitHub couldn't create the repository: ${data.message ?? res.status}`);
    return data.clone_url;
  }

  async createPullRequest(repo: string, input: { head: string; base: string; title: string; body: string }): Promise<{ url: string; number: number }> {
    const token = await this.token();
    if (!token) throw new UserError("Connect GitHub first");
    const res = await this.fetch(`https://api.github.com/repos/${repo}/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "atac" },
      body: JSON.stringify(input),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) throw new UserError(`GitHub couldn't open the pull request: ${data.errors?.[0]?.message ?? data.message ?? res.status}`);
    return { url: data.html_url, number: data.number };
  }

  async findPullRequest(repo: string, branch: string): Promise<{ url: string; number: number } | null> {
    const owner = repo.split("/")[0];
    const open = await this.api<any[]>(`/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    return open[0] ? { url: open[0].html_url, number: open[0].number } : null;
  }

  async repos(): Promise<GitHubRepo[]> {
    const list = await this.api<any[]>("/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member");
    return list.map((r) => ({ fullName: r.full_name, private: !!r.private, description: r.description ?? null, cloneUrl: r.clone_url, pushedAt: r.pushed_at ?? null }));
  }

  async gitAuthArgs(url: string): Promise<string[]> {
    const ssh = SSH_PREFIXES.some((p) => url.startsWith(p));
    if (!ssh && !url.startsWith("https://github.com/")) return [];
    const token = await this.token();
    if (!token) return [];
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    return [
      "-c",
      `http.https://github.com/.extraheader=Authorization: Basic ${basic}`,
      ...(ssh ? SSH_PREFIXES.flatMap((p) => ["-c", `url.https://github.com/.insteadOf=${p}`]) : []),
    ];
  }
}

async function ghCliToken(): Promise<string | null> {
  if (!Bun.which("gh")) return null;
  const proc = Bun.spawn(["gh", "auth", "token"], { stdout: "pipe", stderr: "ignore" });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return code === 0 && out.trim() ? out.trim() : null;
}
