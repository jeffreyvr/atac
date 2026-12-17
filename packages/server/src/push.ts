import type { Database } from "bun:sqlite";
import type { Task, TaskStatus } from "@atac/shared";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import { UserError } from "./errors.ts";
import { latestTurn, type TaskManager } from "./tasks.ts";

type Keys = { publicKey: string; privateKey: string };
type SubscriptionRow = { endpoint: string; p256dh: string; auth: string };
export type PushMessage = { title: string; body: string; url: string; tag: string };

const BUSY: TaskStatus[] = ["running", "waiting"];

export class Push {
  private keys: Keys;
  private last = new Map<string, TaskStatus>();

  send = (sub: SubscriptionRow, payload: string, keys: Keys) =>
    sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      vapidDetails: { subject: this.subject, ...keys },
      TTL: 24 * 3600,
      urgency: "high",
    });

  /** Who runs this server, for the push service. Apple rejects anything but an https URL or a real mailto. */
  private subject: string;

  constructor(
    private db: Database,
    tasks: TaskManager,
    origins: string[] = [],
    private someoneActive: () => boolean = () => false,
  ) {
    this.subject = vapidSubject(origins);
    const saved = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("push_keys");
    this.keys = saved ? JSON.parse(saved.value) : generateVAPIDKeys();
    if (!saved) db.run("INSERT INTO settings (key, value) VALUES ('push_keys', ?)", [JSON.stringify(this.keys)]);
    for (const t of tasks.listTasks()) this.last.set(t.id, t.status);
    tasks.subscribe({
      onEvent() {},
      onTask: (t) => {
        const before = this.last.get(t.id);
        this.last.set(t.id, t.status);
        if (before === t.status) return;
        if (this.someoneActive()) return;
        const message = this.messageFor(t, before, tasks);
        if (message) void this.notify(message);
      },
      onRemove: (id) => void this.last.delete(id),
    });
  }

  get publicKey() {
    return this.keys.publicKey;
  }

  subscribe(input: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }) {
    const { endpoint, keys } = input;
    if (typeof endpoint !== "string" || !/^https:\/\//.test(endpoint) || typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string")
      throw new UserError("Not a push subscription");
    this.db.run(
      "INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth",
      [endpoint, keys.p256dh, keys.auth, Date.now()],
    );
  }

  unsubscribe(endpoint: unknown) {
    this.db.run("DELETE FROM push_subscriptions WHERE endpoint = ?", [String(endpoint)]);
  }

  private messageFor(t: Task, before: TaskStatus | undefined, tasks: TaskManager): PushMessage | null {
    const base = { url: `/t/${t.id}`, tag: t.id };
    const turn = () => latestTurn(tasks.events(t.id));
    if (t.status === "waiting") {
      const { permission, secrets } = turn();
      const body = secrets ? `Asks for secrets: ${secrets.join(", ")}` : permission?.title ? `Asks permission: ${permission.title}` : "The agent is waiting for an answer.";
      return { ...base, title: `${t.title} needs you`, body };
    }
    if (!before || !BUSY.includes(before) || t.queued.length) return null;
    if (t.status === "idle") return { ...base, title: t.title, body: snippet(turn().reply) || "The agent finished." };
    if (t.status === "error") return { ...base, title: `${t.title} failed`, body: snippet(turn().error) || "The agent stopped with an error." };
    return null;
  }

  async notify(message: PushMessage): Promise<string[]> {
    const subs = this.db.query<SubscriptionRow, []>("SELECT endpoint, p256dh, auth FROM push_subscriptions").all();
    const payload = JSON.stringify(message);
    const failures: string[] = [];
    await Promise.all(
      subs.map((sub) =>
        this.send(sub, payload, this.keys).then(
          () => {},
          (e) => {
            // 404 and 410 mean the browser dropped the subscription, such as after the user blocked notifications.
            const { statusCode: code, body } = (e instanceof WebPushError ? e : (e as { statusCode?: number; body?: string })) ?? {};
            if (code === 404 || code === 410) return this.unsubscribe(sub.endpoint);
            const reason = `${new URL(sub.endpoint).host} answered ${code ?? (e instanceof Error ? e.message : String(e))}${body ? ` ${body}` : ""}`;
            console.error(`Push failed: ${reason}`);
            failures.push(reason);
          },
        ),
      ),
    );
    return failures;
  }
}

export function vapidSubject(origins: string[]): string {
  const local = (host: string) => host === "localhost" || /^127\.|^\[?::1\]?$/.test(host) || host.endsWith(".localhost");
  const origin = origins.map((o) => URL.parse(o)).find((u) => u?.protocol === "https:" && !local(u.hostname));
  return origin?.origin ?? "https://github.com/jeffreyvr/atac";
}

function snippet(text: string | null): string {
  if (!text) return "";
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 180 ? `${plain.slice(0, 177)}…` : plain;
}
