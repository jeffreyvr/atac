import type { Profile } from "@atac/shared";
import type { Database } from "bun:sqlite";
import { UserError } from "./errors.ts";

const MAX_AVATAR = 256 * 1024;

export function getProfile(db: Database): Profile {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("profile");
  return { name: "", avatar: null, ...(row ? (JSON.parse(row.value) as Partial<Profile>) : {}) };
}

export function updateProfile(db: Database, body: Record<string, unknown>): Profile {
  const profile = getProfile(db);
  if (body.name !== undefined) {
    if (typeof body.name !== "string") throw new UserError("name must be text");
    profile.name = body.name.trim().slice(0, 60);
  }
  if (body.avatar !== undefined) {
    if (body.avatar !== null && (typeof body.avatar !== "string" || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.avatar)))
      throw new UserError("The avatar must be a PNG, JPEG, or WebP image");
    if (typeof body.avatar === "string" && body.avatar.length > MAX_AVATAR) throw new UserError("The avatar is too large");
    profile.avatar = body.avatar as string | null;
  }
  db.run("INSERT INTO settings (key, value) VALUES ('profile', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(profile)]);
  return profile;
}
