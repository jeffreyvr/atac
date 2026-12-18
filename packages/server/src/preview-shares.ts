import type { Database } from "bun:sqlite";
import { UserError } from "./errors.ts";

export const DEFAULT_SHARE_HOURS = 24;
export const MAX_SHARE_HOURS = 24 * 30;

type Row = { id: string; task_id: string; secret: string; created_at: number; expires_at: number };
export type Share = { id: string; secret: string; createdAt: number; expiresAt: number };

const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
const toShare = (r: Row): Share => ({ id: r.id, secret: r.secret, createdAt: r.created_at, expiresAt: r.expires_at });

export class PreviewShares {
  constructor(
    private db: Database,
    public now: () => number = Date.now,
  ) {}

  active(taskId: string): Share[] {
    this.db.run("DELETE FROM preview_shares WHERE expires_at <= ?", [this.now()]);
    return this.db.query<Row, [string]>("SELECT * FROM preview_shares WHERE task_id = ? ORDER BY created_at").all(taskId).map(toShare);
  }

  create(taskId: string, hours: unknown): Share {
    const h = hours === undefined || hours === null ? DEFAULT_SHARE_HOURS : Number(hours);
    if (!Number.isFinite(h) || h < 1 || h > MAX_SHARE_HOURS) throw new UserError(`A link lasts from 1 hour to ${MAX_SHARE_HOURS / 24} days`);
    const now = this.now();
    const share: Share = { id: Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex"), secret: randomKey(), createdAt: now, expiresAt: now + Math.round(h * 3_600_000) };
    this.db.run("INSERT INTO preview_shares (id, task_id, secret, created_at, expires_at) VALUES (?, ?, ?, ?, ?)", [share.id, taskId, share.secret, share.createdAt, share.expiresAt]);
    return share;
  }

  revoke(taskId: string, id: string) {
    this.db.run("DELETE FROM preview_shares WHERE task_id = ? AND id = ?", [taskId, id]);
  }

  check(taskId: string, secret: string): Share | null {
    const row = this.db.query<Row, [string, string, number]>("SELECT * FROM preview_shares WHERE task_id = ? AND secret = ? AND expires_at > ?").get(taskId, secret, this.now());
    return row ? toShare(row) : null;
  }

  removeTask(taskId: string) {
    this.db.run("DELETE FROM preview_shares WHERE task_id = ?", [taskId]);
  }
}
