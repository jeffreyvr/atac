import type { Database } from "bun:sqlite";
import type { FolderListing, Project } from "@atac/shared";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { UserError } from "./errors.ts";
import * as gitOps from "./git.ts";
import type { GitHub } from "./github.ts";
import type { TaskManager } from "./tasks.ts";

const NAME = /^[A-Za-z0-9][\w.-]{0,99}$/;
const expand = (path: string) => resolve(path.replace(/^~(?=\/|$)/, homedir()));

export class ProjectSources {
  constructor(
    private db: Database,
    private tasks: TaskManager,
    private github: GitHub,
  ) {}

  root(): string {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get("projects_dir");
    return row ? JSON.parse(row.value) : join(homedir(), "code");
  }

  setRoot(path: unknown): string {
    if (typeof path !== "string" || !path.trim()) throw new UserError("Pick a folder");
    const dir = expand(path.trim());
    if (existsSync(dir) && !statSync(dir).isDirectory()) throw new UserError(`${dir} is a file`);
    this.db.run("INSERT INTO settings (key, value) VALUES ('projects_dir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(dir)]);
    return dir;
  }

  async browse(path?: unknown): Promise<FolderListing> {
    const start = typeof path === "string" && path.trim() ? expand(path.trim()) : existsSync(this.root()) ? this.root() : homedir();
    if (!existsSync(start) || !statSync(start).isDirectory()) throw new UserError(`${start} is not a folder`);
    let names: string[] = [];
    try {
      names = readdirSync(start, { withFileTypes: true })
        .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith(".") && d.name !== "node_modules")
        .map((d) => d.name)
        .filter((n) => {
          try {
            return statSync(join(start, n)).isDirectory();
          } catch {
            return false;
          }
        })
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
        .slice(0, 500);
    } catch {
      throw new UserError(`ATAC can't read ${start}`);
    }
    const parent = dirname(start);
    return {
      path: start,
      parent: parent === start ? null : parent,
      repo: existsSync(join(start, ".git")),
      entries: names.map((name) => ({ name, path: join(start, name), repo: existsSync(join(start, name, ".git")) })),
    };
  }

  async clone(url: unknown, name?: unknown): Promise<Project> {
    const source = typeof url === "string" ? url.trim() : "";
    // A leading dash would be read as an option, and ext:: runs commands; neither is a repository.
    if (!/^(https?:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/)/.test(source)) throw new UserError("Paste a repository URL, such as https://github.com/you/app");
    const dir = this.target(name || basename(source.replace(/\/+$/, "")).replace(/\.git$/, ""));
    mkdirSync(dirname(dir), { recursive: true });
    try {
      await gitOps.git(dirname(dir), [...(await this.github.gitAuthArgs(source)), "clone", "-q", "--", source, dir]);
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      const message = e instanceof Error ? e.message : String(e);
      throw new UserError(
        /could not read Username|Authentication failed|terminal prompts disabled|not found/i.test(message) && /github\.com/.test(source)
          ? "GitHub didn't let ATAC clone that. Check the URL, or connect GitHub in Settings for private repositories."
          : `Cloning failed: ${message.split("\n").at(-1)}`,
      );
    }
    return this.tasks.addProject({ path: dir });
  }

  async create(name: unknown, github?: unknown): Promise<Project> {
    const dir = this.target(name);
    mkdirSync(dir, { recursive: true });
    try {
      await gitOps.git(dir, ["init", "-q", "-b", "main"]);
      await gitOps.git(dir, ["commit", "-q", "--allow-empty", "-m", "Initial commit"]);
      if (github === "private" || github === "public") {
        const remote = await this.github.createRepo(basename(dir), github === "private");
        await gitOps.git(dir, ["remote", "add", "origin", remote]);
        await gitOps.git(dir, [...(await this.github.gitAuthArgs(remote)), "push", "-q", "-u", "origin", "main"]);
      }
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e instanceof gitOps.GitError ? new UserError(e.message) : e;
    }
    return this.tasks.addProject({ path: dir });
  }

  async fetch(projectId: string): Promise<{ ok: true }> {
    const { path } = this.tasks.project(projectId);
    const url = await gitOps.originUrl(path);
    if (!url) throw new UserError("The project has no origin remote to fetch from");
    try {
      await gitOps.git(path, [...(await this.github.gitAuthArgs(url)), "fetch", "-q", "--prune", "origin"]);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new UserError(`Fetching failed: ${message.split("\n").at(-1)}`);
    }
    return { ok: true };
  }

  private target(name: unknown): string {
    const n = typeof name === "string" ? name.trim() : "";
    if (!NAME.test(n)) throw new UserError("Use letters, numbers, dots, dashes, and underscores for the name");
    const dir = join(this.root(), n);
    if (existsSync(dir)) throw new UserError(`${dir} already exists. Add it as a folder instead.`);
    return dir;
  }
}
