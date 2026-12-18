import { Database } from "bun:sqlite";

export function openDb(file: string): Database {
  const db = new Database(file, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS credentials (
      id TEXT PRIMARY KEY,
      public_key BLOB NOT NULL,
      counter INTEGER NOT NULL,
      transports TEXT NOT NULL,
      rp_id TEXT NOT NULL,
      device_name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pairing_codes (
      code_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      credential_id TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      base_ref TEXT NOT NULL,
      worktree TEXT NOT NULL,
      acp_session_id TEXT,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      preset TEXT,
      command TEXT,
      defaults TEXT NOT NULL,
      options TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS preview_shares (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      secret TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mcp_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      access TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS skill_sources (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      ref TEXT,
      subpath TEXT NOT NULL,
      disabled TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_secrets (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, name)
    );
    CREATE TABLE IF NOT EXISTS events (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (task_id, seq)
    );
  `);
  const taskColumns = db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((c) => c.name);
  if (!taskColumns.includes("preview_setup")) db.exec("ALTER TABLE tasks ADD COLUMN preview_setup TEXT");
  if (!taskColumns.includes("archived_at")) db.exec("ALTER TABLE tasks ADD COLUMN archived_at INTEGER");
  if (!taskColumns.includes("config")) db.exec("ALTER TABLE tasks ADD COLUMN config TEXT NOT NULL DEFAULT '{}'");
  if (!taskColumns.includes("queue")) db.exec("ALTER TABLE tasks ADD COLUMN queue TEXT NOT NULL DEFAULT '[]'");
  const projectColumns = db.query<{ name: string }, []>("PRAGMA table_info(projects)").all().map((c) => c.name);
  if (!projectColumns.includes("icon")) db.exec("ALTER TABLE projects ADD COLUMN icon TEXT");
  if (!projectColumns.includes("icon_updated_at")) db.exec("ALTER TABLE projects ADD COLUMN icon_updated_at INTEGER");
  if (!projectColumns.includes("preview_github")) db.exec("ALTER TABLE projects ADD COLUMN preview_github INTEGER NOT NULL DEFAULT 0");
  return db;
}
