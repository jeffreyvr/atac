import { createHash } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { UserError } from "./errors.ts";
import { git } from "./git.ts";

export const MAX_FILE_BYTES = 1024 * 1024;

export type ChangeStatus = "A" | "M" | "R";

export type FileEntry = {
  name: string;
  path: string;
  type: "dir" | "file";
  size: number | null;
  change?: ChangeStatus;
};

export type FileContent =
  | { path: string; size: number; kind: "text"; content: string; version: string; change?: ChangeStatus }
  | { path: string; size: number; kind: "binary" | "large"; change?: ChangeStatus };

const json = (data: unknown) => Response.json(data, { headers: { "cache-control": "no-store" } });

export type SavedFile = { path: string; size: number; version: string; change?: ChangeStatus };

export async function handleFiles(req: Request, url: URL, worktree: string, rest: string, baseRef?: string): Promise<Response | null> {
  const rel = url.searchParams.get("path") ?? "";
  if (req.method === "GET" && rest === "/tree") return json(await listDir(worktree, rel, baseRef));
  if (req.method === "GET" && rest === "/content") return json(await readFile(worktree, rel, baseRef));
  if (req.method === "GET" && rest === "/list") return json(await listAll(worktree));
  if (req.method === "GET" && rest === "/raw") return serveRaw(worktree, rel);
  if (req.method === "PUT" && rest === "/content") {
    const body = (await req.json().catch(() => null)) as { content?: unknown; baseVersion?: unknown } | null;
    if (typeof body?.content !== "string") throw new UserError("Send the file's content as a string");
    if (body.baseVersion !== null && typeof body.baseVersion !== "string") throw new UserError("Send the version the edit started from");
    const saved = await saveFile(worktree, rel, body.content, body.baseVersion, baseRef);
    if ("conflict" in saved) return Response.json({ error: saved.conflict, version: saved.version }, { status: 409, headers: { "cache-control": "no-store" } });
    return json(saved);
  }
  if (req.method === "DELETE" && rest === "/content") {
    await removeEntry(worktree, rel);
    return json({ ok: true });
  }
  if (req.method === "PATCH" && rest === "/content") {
    const body = (await req.json().catch(() => null)) as { to?: unknown } | null;
    if (typeof body?.to !== "string") throw new UserError("Send the new path as `to`");
    return json(await moveEntry(worktree, rel, body.to));
  }
  return null;
}

const versionOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 32);

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function readBytes(abs: string, size: number): Promise<Uint8Array> {
  const handle = await open(abs, "r");
  try {
    const bytes = new Uint8Array(size);
    const { bytesRead } = await handle.read(bytes, 0, size, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function saveFile(
  worktree: string,
  rel: string,
  content: string,
  baseVersion: string | null,
  baseRef?: string,
): Promise<SavedFile | { conflict: string; version: string | null }> {
  const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
  const name = parts.pop();
  if (rel.startsWith("/") || name === "..") throw new UserError("Paths must stay inside the task's worktree");
  if (name === ".git") throw new UserError("The .git folder is hidden");
  if (!name || rel.endsWith("/")) throw new UserError("Choose a file to save");
  if (parts.includes("..")) throw new UserError("Paths must stay inside the task's worktree");
  if (parts.includes(".git")) throw new UserError("The .git folder is hidden");
  if (baseVersion === null) await makeFolders(worktree, parts);
  const { root, abs: dir } = await confine(worktree, parts.join("/"));
  if (!(await stat(dir)).isDirectory()) throw new UserError(`${parts.join("/")} is not a folder`);
  const path = [...parts, name].join("/");
  const bytes = new TextEncoder().encode(content);
  if (bytes.length > MAX_FILE_BYTES) throw new UserError(`${path} would be over 1 MB, too large to save here`);

  let target = join(dir, name);
  const existing = await lstat(target).catch(() => null);
  if (existing) {
    target = (await confine(worktree, path)).abs;
    const s = await stat(target);
    if (!s.isFile()) throw new UserError(`${path} is not a regular file`);
    if (s.size > MAX_FILE_BYTES) throw new UserError(`${path} is over 1 MB, too large to edit here`);
    const current = await readBytes(target, s.size);
    if (decodeText(current) === null) throw new UserError(`${path} is a binary file, so it can't be saved here`);
    const version = versionOf(current);
    if (baseVersion === null) return { conflict: `${path} already exists`, version };
    if (baseVersion !== version) return { conflict: `${path} changed since you opened it`, version };
  } else if (baseVersion !== null) return { conflict: `${path} was deleted since you opened it`, version: null };
  if (!inside(root, await realpath(dirname(target)))) throw new UserError("That path points outside the task's worktree");
  await writeFile(target, bytes, existing ? undefined : { flag: "wx" });
  return { path, size: bytes.length, version: versionOf(bytes), change: changeOf(await changedFiles(worktree, baseRef), path, "file") };
}

async function makeFolders(worktree: string, parts: string[]) {
  let have = parts.length;
  while (have > 0 && !(await lstat(join(worktree, ...parts.slice(0, have))).catch(() => null))) have--;
  if (have === parts.length) return;
  const { abs: base } = await confine(worktree, parts.slice(0, have).join("/"));
  await mkdir(join(base, ...parts.slice(have)), { recursive: true });
}

async function entry(worktree: string, rel: string): Promise<{ abs: string; path: string; parts: string[] }> {
  const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
  const name = parts.pop();
  if (rel.startsWith("/") || parts.includes("..") || name === "..") throw new UserError("Paths must stay inside the task's worktree");
  if (parts.includes(".git") || name === ".git") throw new UserError("The .git folder is hidden");
  if (!name) throw new UserError("Choose a file or folder");
  const { root, abs: dir } = await confine(worktree, parts.join("/"));
  const abs = join(dir, name);
  if (!inside(root, abs) || abs === root) throw new UserError("Paths must stay inside the task's worktree");
  return { abs, path: [...parts, name].join("/"), parts: [...parts, name] };
}

async function removeEntry(worktree: string, rel: string) {
  const { abs, path } = await entry(worktree, rel);
  if (!(await lstat(abs).catch(() => null))) throw new UserError(`${path} does not exist`);
  await rm(abs, { recursive: true });
}

async function moveEntry(worktree: string, from: string, to: string): Promise<{ path: string }> {
  const src = await entry(worktree, from);
  if (!(await lstat(src.abs).catch(() => null))) throw new UserError(`${src.path} does not exist`);
  const destParts = to.split(/[\\/]+/).filter((p) => p && p !== ".");
  if (to.startsWith("/") || destParts.includes("..")) throw new UserError("Paths must stay inside the task's worktree");
  if (destParts.includes(".git")) throw new UserError("The .git folder is hidden");
  if (destParts.join("/") === src.path) return { path: src.path };
  if (destParts.join("/").startsWith(`${src.path}/`)) throw new UserError("A folder can't move into itself");
  await makeFolders(worktree, destParts.slice(0, -1));
  const dest = await entry(worktree, to);
  if (await lstat(dest.abs).catch(() => null)) throw new UserError(`${dest.path} already exists`);
  await rename(src.abs, dest.abs);
  return { path: dest.path };
}

export async function worktreeFile(worktree: string, rel: string): Promise<{ abs: string; path: string; size: number }> {
  if (rel.startsWith("/")) {
    const root = await realpath(worktree);
    const base = [worktree, root].find((r) => rel.startsWith(`${r}/`));
    if (!base) throw new UserError("Paths must stay inside the task's worktree");
    rel = rel.slice(base.length + 1);
  }
  const { abs, rel: path } = await confine(worktree, rel);
  const s = await stat(abs);
  if (!s.isFile()) throw new UserError(`${path} is not a file`);
  return { abs, path, size: s.size };
}

async function serveRaw(worktree: string, rel: string): Promise<Response> {
  const { abs, path } = await worktreeFile(worktree, rel);
  const type = Bun.file(abs).type.split(";")[0]!.trim();
  const inline = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type);
  const name = path.split("/").pop()!.replace(/["\\\r\n]/g, "_");
  return new Response(Bun.file(abs), {
    headers: {
      "content-type": inline ? type : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

async function confine(worktree: string, rel: string): Promise<{ root: string; abs: string; rel: string }> {
  const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
  if (rel.startsWith("/") || parts.includes("..")) throw new UserError("Paths must stay inside the task's worktree");
  if (parts.includes(".git")) throw new UserError("The .git folder is hidden");
  const root = await realpath(worktree);
  let abs: string;
  try {
    abs = await realpath(join(root, ...parts));
  } catch {
    throw new UserError(`${parts.join("/") || "The worktree"} does not exist`);
  }
  if (!inside(root, abs)) throw new UserError("That path points outside the task's worktree");
  if (relative(root, abs).split(sep).includes(".git")) throw new UserError("The .git folder is hidden");
  return { root, abs, rel: parts.join("/") };
}

const inside = (root: string, abs: string) => abs === root || abs.startsWith(root + sep);

async function listDir(worktree: string, rel: string, baseRef?: string): Promise<{ path: string; entries: FileEntry[] }> {
  const { root, abs, rel: dir } = await confine(worktree, rel);
  if (!(await stat(abs)).isDirectory()) throw new UserError(`${dir} is not a folder`);
  const [names, changes] = await Promise.all([readdir(abs), changedFiles(worktree, baseRef)]);
  const entries: FileEntry[] = [];
  for (const name of names) {
    if (name === ".git") continue;
    const path = dir ? `${dir}/${name}` : name;
    const full = join(abs, name);
    let type: FileEntry["type"] = "file";
    let size: number | null = null;
    try {
      const l = await lstat(full);
      const target = l.isSymbolicLink() ? await realpath(full) : full;
      if (inside(root, target)) {
        const s = l.isSymbolicLink() ? await stat(target) : l;
        type = s.isDirectory() ? "dir" : "file";
        size = s.isDirectory() ? null : s.size;
      }
    } catch {
    }
    entries.push({ name, path, type, size, change: changeOf(changes, path, type) });
  }
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.type === "dir" ? -1 : 1));
  return { path: dir, entries };
}

const MAX_LISTED_FILES = 50_000;

async function listAll(worktree: string): Promise<{ files: string[]; truncated: boolean }> {
  const [listed, deleted] = await Promise.all([
    git(worktree, ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate", "-z"]),
    git(worktree, ["ls-files", "--deleted", "-z"]),
  ]);
  const gone = new Set(deleted.split("\0"));
  const files = listed.split("\0").filter((p) => p && !gone.has(p));
  files.sort();
  return { files: files.slice(0, MAX_LISTED_FILES), truncated: files.length > MAX_LISTED_FILES };
}

async function readFile(worktree: string, rel: string, baseRef?: string): Promise<FileContent> {
  const { abs, rel: path } = await confine(worktree, rel);
  if (!path) throw new UserError("Choose a file to open");
  const s = await stat(abs);
  if (s.isDirectory()) throw new UserError(`${path} is a folder`);
  if (!s.isFile()) throw new UserError(`${path} is not a regular file`);
  const change = changeOf(await changedFiles(worktree, baseRef), path, "file");
  if (s.size > MAX_FILE_BYTES) return { path, size: s.size, kind: "large", change };
  const bytes = await readBytes(abs, s.size);
  const content = decodeText(bytes);
  if (content === null) return { path, size: s.size, kind: "binary", change };
  return { path, size: bytes.length, kind: "text", content, version: versionOf(bytes), change };
}

async function changedFiles(worktree: string, baseRef?: string): Promise<Map<string, ChangeStatus>> {
  const changes = new Map<string, ChangeStatus>();
  if (!baseRef) return changes;
  try {
    const mergeBase = (await git(worktree, ["merge-base", baseRef, "HEAD"])).trim();
    const [diff, untracked] = await Promise.all([
      git(worktree, ["diff", "--name-status", "--find-renames", "-z", mergeBase]),
      git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    const fields = diff.split("\0");
    for (let i = 0; i < fields.length - 1; ) {
      const code = fields[i++]![0];
      if (code === "R" || code === "C") {
        i++; // the old path
        changes.set(fields[i++]!, code === "R" ? "R" : "A");
      } else if (code === "A" || code === "M" || code === "T") changes.set(fields[i++]!, code === "A" ? "A" : "M");
      else i++;
    }
    for (const path of untracked.split("\0")) if (path) changes.set(path, "A");
  } catch {
  }
  return changes;
}

function changeOf(changes: Map<string, ChangeStatus>, path: string, type: FileEntry["type"]): ChangeStatus | undefined {
  if (type === "file") return changes.get(path);
  const prefix = `${path}/`;
  for (const p of changes.keys()) if (p.startsWith(prefix)) return "M";
  return undefined;
}
