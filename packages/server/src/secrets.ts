import type { Database } from "bun:sqlite";
import type { ProjectSecret } from "@atac/shared";
import { UserError } from "./errors.ts";

/** Names ATAC sets itself or that would change how Compose and the shell behave. */
const RESERVED = new Set(["ATAC_PREVIEW_URL", "ATAC_UID", "ATAC_GID", "PATH", "HOME", "USER", "SHELL", "PWD", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]);
const MAX_VALUE = 16_384;

export function secretName(v: unknown): string {
  const name = typeof v === "string" ? v.trim() : "";
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw new UserError(`${name || "A secret"} isn't a valid environment variable name`);
  if (RESERVED.has(name.toUpperCase()) || name.toUpperCase().startsWith("COMPOSE_")) throw new UserError(`${name} is reserved`);
  return name;
}

export function secretValue(name: string, v: unknown): string {
  if (typeof v !== "string" || !v) throw new UserError(`Enter a value for ${name}`);
  if (v.length > MAX_VALUE) throw new UserError(`${name} is longer than ${MAX_VALUE} characters`);
  if (v.includes("\0")) throw new UserError(`${name} contains a null byte`);
  return v;
}

/**
 * Secrets for a project's previews, such as license and API keys. They live in ATAC's database, outside every
 * worktree, so they never end up in a commit or in the chat. Previews get them as environment variables.
 */
export class SecretStore {
  constructor(private db: Database) {}

  list(projectId: string): ProjectSecret[] {
    return this.db
      .query<{ name: string; updated_at: number }, [string]>("SELECT name, updated_at FROM project_secrets WHERE project_id = ? ORDER BY name")
      .all(projectId)
      .map((r) => ({ name: r.name, updatedAt: r.updated_at }));
  }

  values(projectId: string): Record<string, string> {
    const rows = this.db.query<{ name: string; value: string }, [string]>("SELECT name, value FROM project_secrets WHERE project_id = ?").all(projectId);
    return Object.fromEntries(rows.map((r) => [r.name, r.value]));
  }

  set(projectId: string, entries: Record<string, string>) {
    const now = Date.now();
    this.db.transaction(() => {
      for (const [name, value] of Object.entries(entries))
        this.db.run(
          "INSERT INTO project_secrets (project_id, name, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
          [projectId, secretName(name), secretValue(name, value), now],
        );
    })();
  }

  sharesGitHub(projectId: string): boolean {
    return !!this.db.query<{ preview_github: number }, [string]>("SELECT preview_github FROM projects WHERE id = ?").get(projectId)?.preview_github;
  }

  setSharesGitHub(projectId: string, on: boolean) {
    this.db.run("UPDATE projects SET preview_github = ? WHERE id = ?", [on ? 1 : 0, projectId]);
  }

  async previewValues(projectId: string, githubToken: () => Promise<string | null>): Promise<Record<string, string>> {
    const values = this.values(projectId);
    if (values.GH_TOKEN === undefined && this.sharesGitHub(projectId)) {
      const token = await githubToken();
      if (token) values.GH_TOKEN = token;
    }
    return values;
  }

  remove(projectId: string, name: string) {
    this.db.run("DELETE FROM project_secrets WHERE project_id = ? AND name = ?", [projectId, name]);
  }
}
