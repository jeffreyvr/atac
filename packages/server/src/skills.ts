import type { SkillInfo, SkillSource } from "@atac/shared";
import type { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { UserError } from "./errors.ts";
import { git } from "./git.ts";

// ~/.claude/skills: Claude Code, Grok, Qwen Code, OpenCode, Copilot, Cursor. ~/.agents/skills: Codex, Gemini CLI, Qwen Code, OpenCode.
export const SKILL_DIRS = [".claude/skills", ".agents/skills"];

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

type Row = { id: string; url: string; ref: string | null; subpath: string; disabled: string; created_at: number; updated_at: number };
type Found = { name: string; description: string; dir: string };
type Scan = { skills: Found[]; claudeOnly: string[] };

export function parseSource(input: string): { url: string; ref: string | null; subpath: string; label: string } {
  const text = input.trim().replace(/\/+$/, "");
  const short = text.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (short) return { url: `https://github.com/${short[1]}/${short[2]!.replace(/\.git$/, "")}`, ref: null, subpath: "", label: `${short[1]}/${short[2]!.replace(/\.git$/, "")}` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UserError("Enter a GitHub repository, such as owner/repo, or an https:// git URL");
  }
  if (url.protocol !== "https:") throw new UserError("Use an https:// URL");
  if (url.username || url.password) throw new UserError("Leave the password out of the URL");
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.hostname === "github.com" && parts.length >= 2) {
    const [owner, repo, kind, ref, ...rest] = parts as [string, string, ...string[]];
    const name = repo.replace(/\.git$/, "");
    const subpath = kind === "tree" && ref ? rest.join("/") : "";
    if (subpath.split("/").includes("..")) throw new UserError("That path leaves the repository");
    return { url: `https://github.com/${owner}/${name}`, ref: kind === "tree" && ref ? ref : null, subpath, label: [`${owner}/${name}`, subpath].filter(Boolean).join("/") };
  }
  if (parts.length === 0) throw new UserError("That URL has no repository in it");
  return { url: `${url.origin}${url.pathname}`, ref: null, subpath: "", label: `${url.hostname}/${parts.join("/").replace(/\.git$/, "")}` };
}

export function frontMatter(text: string): Record<string, string> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i]!.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2]!.trim();
    if (/^[>|][-+]?$/.test(value) || value === "") {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) block.push(lines[++i]!.trim());
      value = block.join(" ");
    }
    const quoted = value.match(/^(["'])([\s\S]*)\1$/);
    out[kv[1]!] = !quoted ? value : quoted[1] === '"' ? quoted[2]!.replace(/\\(.)/g, "$1") : quoted[2]!.replaceAll("''", "'");
  }
  return out;
}

function inside(root: string, path: string): string | null {
  try {
    const real = realpathSync(path);
    const rel = relative(root, real);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)) ? real : null;
  } catch {
    return null;
  }
}

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const readJson = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

export function scanSource(root: string, subpath = ""): Scan {
  const realRoot = realpathSync(root);
  const base = inside(realRoot, join(realRoot, subpath));
  if (!base) throw new UserError("That folder isn't in the repository");
  const skills: Found[] = [];
  const claudeOnly = new Set<string>();

  const addSkill = (dir: string) => {
    const real = inside(realRoot, dir);
    if (!real || !existsSync(join(real, "SKILL.md"))) return;
    const meta = frontMatter(readFileSync(join(real, "SKILL.md"), "utf8"));
    const name = meta.name && NAME.test(meta.name) ? meta.name : basename(real);
    if (!NAME.test(name) || skills.some((s) => s.name === name)) return;
    skills.push({ name, description: meta.description ?? "", dir: real });
  };
  const addSkillsIn = (dir: string) => {
    if (!isDir(dir)) return;
    for (const entry of readdirSync(dir).sort()) addSkill(join(dir, entry));
  };
  const addPlugin = (dir: string) => {
    const plugin = inside(realRoot, dir);
    if (!plugin) return;
    const manifest = readJson(join(plugin, ".claude-plugin/plugin.json")) ?? {};
    const extra = typeof manifest.skills === "string" ? [manifest.skills] : Array.isArray(manifest.skills) ? manifest.skills : [];
    for (const path of ["skills", ...extra.filter((p: unknown) => typeof p === "string")]) {
      if (existsSync(join(plugin, path, "SKILL.md"))) addSkill(join(plugin, path));
      else addSkillsIn(join(plugin, path));
    }
    if (isDir(join(plugin, "agents")) || manifest.agents) claudeOnly.add("subagents");
    if (isDir(join(plugin, "hooks")) || existsSync(join(plugin, "hooks.json")) || manifest.hooks) claudeOnly.add("hooks");
    if (existsSync(join(plugin, ".mcp.json")) || manifest.mcpServers) claudeOnly.add("MCP servers");
    if (isDir(join(plugin, "commands")) || manifest.commands) claudeOnly.add("slash commands");
  };

  if (existsSync(join(base, "SKILL.md"))) {
    addSkill(base);
    return { skills, claudeOnly: [] };
  }
  const marketplace = readJson(join(base, ".claude-plugin/marketplace.json"));
  if (Array.isArray(marketplace?.plugins)) {
    for (const p of marketplace.plugins) if (typeof p?.source === "string") addPlugin(join(base, p.source));
  }
  if (existsSync(join(base, ".claude-plugin/plugin.json"))) addPlugin(base);
  addSkillsIn(join(base, "skills"));
  if (skills.length === 0) {
    const walk = (dir: string, depth: number) => {
      for (const entry of readdirSync(dir).sort()) {
        if (entry.startsWith(".") || SKIP_DIRS.has(entry)) continue;
        const path = join(dir, entry);
        if (!isDir(path)) continue;
        if (existsSync(join(path, "SKILL.md"))) addSkill(path);
        else if (depth < 3) walk(path, depth + 1);
      }
    };
    walk(base, 1);
  }
  return { skills, claudeOnly: [...claudeOnly] };
}

export class Skills {
  private readonly sourcesDir: string;
  private scans = new Map<string, Scan>();
  private conflicts = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private db: Database,
    dir: string,
    private home = homedir(),
  ) {
    this.sourcesDir = join(dir, "sources");
    mkdirSync(this.sourcesDir, { recursive: true });
    this.sourcesDir = realpathSync(this.sourcesDir);
  }

  private rows(): Row[] {
    return this.db.query<Row, []>("SELECT * FROM skill_sources ORDER BY created_at, id").all();
  }

  private row(id: string): Row {
    const row = this.db.query<Row, [string]>("SELECT * FROM skill_sources WHERE id = ?").get(id);
    if (!row) throw new UserError("That skill source is gone");
    return row;
  }

  private scan(row: Row): Scan {
    let scan = this.scans.get(row.id);
    if (!scan) {
      try {
        scan = scanSource(join(this.sourcesDir, row.id), row.subpath);
      } catch {
        scan = { skills: [], claudeOnly: [] };
      }
      this.scans.set(row.id, scan);
    }
    return scan;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  async list(): Promise<SkillSource[]> {
    const out: SkillSource[] = [];
    const taken = new Set<string>();
    for (const row of this.rows()) {
      const disabled = new Set<string>(JSON.parse(row.disabled));
      const commit = await git(join(this.sourcesDir, row.id), ["rev-parse", "--short", "HEAD"]).catch(() => "");
      const { skills, claudeOnly } = this.scan(row);
      const infos: SkillInfo[] = skills.map((s) => {
        const conflict = taken.has(s.name) ? "Another source has a skill with this name" : this.conflicts.get(s.name);
        if (!disabled.has(s.name)) taken.add(s.name);
        return { name: s.name, description: s.description, enabled: !disabled.has(s.name), ...(conflict && { conflict }) };
      });
      out.push({ id: row.id, url: row.url, label: parseSource(row.url).label + (row.subpath ? `/${row.subpath}` : ""), commit: commit.trim(), updatedAt: row.updated_at, skills: infos, claudeOnly });
    }
    return out;
  }

  add(input: unknown): Promise<SkillSource[]> {
    return this.serial(async () => {
      if (typeof input !== "string" || !input.trim()) throw new UserError("Enter a repository");
      const source = parseSource(input);
      if (this.rows().some((r) => r.url === source.url && r.subpath === source.subpath)) throw new UserError("That source is already added");
      const slug = source.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "source";
      let id = slug;
      for (let n = 2; existsSync(join(this.sourcesDir, id)) || this.db.query("SELECT 1 FROM skill_sources WHERE id = ?").get(id); n++) id = `${slug}-${n}`;
      const dir = join(this.sourcesDir, id);
      try {
        await git(this.sourcesDir, ["clone", "-q", "--depth", "1", ...(source.ref ? ["--branch", source.ref] : []), "--", source.url, dir]);
        const scan = scanSource(dir, source.subpath);
        if (scan.skills.length === 0) throw new UserError("No skills there: ATAC looks for folders with a SKILL.md");
        this.scans.set(id, scan);
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        throw e;
      }
      const now = Date.now();
      this.db.run("INSERT INTO skill_sources (id, url, ref, subpath, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", [id, source.url, source.ref, source.subpath, now, now]);
      this.sync();
      return this.list();
    });
  }

  update(id: string): Promise<SkillSource[]> {
    return this.serial(async () => {
      const row = this.row(id);
      const dir = join(this.sourcesDir, id);
      await git(dir, ["fetch", "-q", "--depth", "1", "origin", row.ref ?? "HEAD"]);
      await git(dir, ["reset", "-q", "--hard", "FETCH_HEAD"]);
      this.scans.delete(id);
      this.db.run("UPDATE skill_sources SET updated_at = ? WHERE id = ?", [Date.now(), id]);
      this.sync();
      return this.list();
    });
  }

  remove(id: string): Promise<SkillSource[]> {
    return this.serial(async () => {
      this.row(id);
      this.db.run("DELETE FROM skill_sources WHERE id = ?", [id]);
      this.scans.delete(id);
      this.sync();
      rmSync(join(this.sourcesDir, id), { recursive: true, force: true });
      return this.list();
    });
  }

  setEnabled(id: string, name: unknown, enabled: unknown): Promise<SkillSource[]> {
    return this.serial(async () => {
      const row = this.row(id);
      const all = this.scan(row).skills.map((s) => s.name);
      const disabled = new Set<string>(JSON.parse(row.disabled));
      const names = typeof name === "string" ? [name] : all;
      if (typeof name === "string" && !all.includes(name)) throw new UserError("That skill is gone");
      for (const n of names) enabled === false ? disabled.add(n) : disabled.delete(n);
      this.db.run("UPDATE skill_sources SET disabled = ? WHERE id = ?", [JSON.stringify([...disabled].filter((n) => all.includes(n))), id]);
      this.sync();
      return this.list();
    });
  }

  sync() {
    const wanted = new Map<string, string>();
    for (const row of this.rows()) {
      const disabled = new Set<string>(JSON.parse(row.disabled));
      for (const s of this.scan(row).skills) if (!disabled.has(s.name) && !wanted.has(s.name)) wanted.set(s.name, s.dir);
    }
    this.conflicts.clear();
    for (const sub of SKILL_DIRS) {
      const dir = join(this.home, sub);
      if (existsSync(dir)) {
        for (const entry of readdirSync(dir)) {
          const path = join(dir, entry);
          const target = this.ownLink(path);
          if (target !== null && wanted.get(entry) !== target) unlinkSync(path);
        }
      }
      for (const [name, target] of wanted) {
        const path = join(dir, name);
        let existing: string | null = null;
        try {
          existing = lstatSync(path).isSymbolicLink() ? resolve(dir, readlinkSync(path)) : path;
        } catch {}
        if (existing === null) {
          mkdirSync(dir, { recursive: true });
          symlinkSync(target, path, "dir");
        } else if (existing !== target && inside(target, path) !== target) {
          this.conflicts.set(name, `~/${sub}/${name}`);
        }
      }
    }
  }

  private ownLink(path: string): string | null {
    try {
      if (!lstatSync(path).isSymbolicLink()) return null;
      const target = resolve(join(path, ".."), readlinkSync(path));
      return target.startsWith(this.sourcesDir + sep) ? target : null;
    } catch {
      return null;
    }
  }
}
