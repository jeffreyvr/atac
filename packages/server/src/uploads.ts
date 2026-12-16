import type { PromptAttachment } from "@atac/shared";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UserError } from "./errors.ts";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export const UPLOAD_DIR = ".atac/uploads";

export type Upload = {
  path: string;
  relPath: string;
  name: string;
  size: number;
  type: string;
};

export async function handleUpload(req: Request, worktree: string): Promise<Upload> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES) throw new UserError("Files over 25 MB can't be uploaded");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) throw new UserError("The file is empty");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new UserError("Files over 25 MB can't be uploaded");

  const raw = decodeURIComponent(req.headers.get("x-file-name") ?? "") || "file";
  return saveUpload(worktree, raw, bytes, req.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream");
}

export async function saveUpload(worktree: string, rawName: string, bytes: Uint8Array, type: string): Promise<Upload> {
  const name = rawName.split(/[\\/]/).pop()!.replace(/[^\w.\-]+/g, "-").replace(/^[.-]+/, "").slice(-120) || "file";
  const root = await realpath(worktree);
  const dir = join(root, UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  await ignoreFolderInGit(dir);
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const file = `${stamp}-${crypto.randomUUID().slice(0, 6)}-${name}`;
  await writeFile(join(dir, file), bytes, { flag: "wx" });
  return {
    path: join(dir, file),
    relPath: `${UPLOAD_DIR}/${file}`,
    name,
    size: bytes.length,
    type,
  };
}

export const INLINE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export type Attachment = PromptAttachment & { path: string };

const UPLOAD_NAME = /^\d{14}-[0-9a-f]{6}-[\w.\-]+$/;

async function findUpload(worktree: string, file: string): Promise<Attachment | null> {
  if (!UPLOAD_NAME.test(file)) return null;
  let path: string;
  let size: number;
  try {
    path = join(await realpath(worktree), UPLOAD_DIR, file);
    const info = await stat(path);
    if ((await realpath(path)) !== path || !info.isFile()) return null;
    size = info.size;
  } catch {
    return null;
  }
  return {
    path,
    relPath: `${UPLOAD_DIR}/${file}`,
    name: file.replace(/^\d{14}-[0-9a-f]{6}-/, ""),
    size,
    type: Bun.file(path).type.split(";")[0]!.trim() || "application/octet-stream",
  };
}

export async function resolveAttachments(worktree: string, relPaths: unknown): Promise<Attachment[]> {
  if (relPaths === undefined || relPaths === null) return [];
  if (!Array.isArray(relPaths) || relPaths.some((p) => typeof p !== "string")) throw new UserError("Attachments must be a list of upload paths");
  if (relPaths.length > 20) throw new UserError("Attach at most 20 files");
  const out: Attachment[] = [];
  for (const rel of new Set(relPaths as string[])) {
    const prefix = `${UPLOAD_DIR}/`;
    const file = rel.startsWith(prefix) ? rel.slice(prefix.length) : "";
    const found = !rel.includes("..") && !file.includes("/") && !file.includes("\\") ? await findUpload(worktree, file) : null;
    if (!found) throw new UserError(`${rel} is not a file uploaded to this task`);
    out.push(found);
  }
  return out;
}

export async function serveUpload(worktree: string, file: string): Promise<Response> {
  const upload = await findUpload(worktree, file);
  if (!upload) return Response.json({ error: "Not found" }, { status: 404 });
  const inline = INLINE_IMAGE_TYPES.includes(upload.type);
  return new Response(Bun.file(upload.path), {
    headers: {
      "content-type": inline ? upload.type : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${upload.name}"`,
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=86400",
    },
  });
}

const ignoreFolderInGit = (dir: string) => writeFile(join(dir, ".gitignore"), "*\n");
