import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { startServer } from "../src/server.ts";

const root = mkdtempSync(join(tmpdir(), "atac-files-"));
const repo = join(root, "repo");
mkdirSync(join(repo, "src/lib"), { recursive: true });
writeFileSync(join(repo, "README.md"), "hello\n");
writeFileSync(join(repo, "src/index.ts"), "export const x = 1;\n");
writeFileSync(join(repo, "src/lib/util.ts"), "export const y = 2;\n");
writeFileSync(join(repo, "logo.bin"), new Uint8Array([0x89, 0x50, 0x00, 0x01]));
writeFileSync(join(repo, "big.txt"), "a".repeat(1024 * 1024 + 1));
writeFileSync(join(root, "secret.txt"), "top secret\n");
symlinkSync(join(root, "secret.txt"), join(repo, "escape.txt"));
symlinkSync(root, join(repo, "escape-dir"));
symlinkSync("src/index.ts", join(repo, "inside.ts"));
await git(repo, ["init", "-q", "-b", "main"]);
await git(repo, ["add", "-A"]);
await git(repo, ["commit", "-q", "-m", "init"]);

const app = startServer({
  dataDir: join(root, "data"),
  host: "127.0.0.1",
  port: 0,
  localToken: "test-token",
  agents: [{ id: "fake", name: "Fake", command: [process.execPath, join(import.meta.dir, "fake-agent.ts")] }],
});
const base = `http://127.0.0.1:${app.server.port}`;
afterAll(() => {
  app.stop();
  rmSync(root, { recursive: true, force: true });
});

let cookie = "";
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
};

async function until<T>(fn: () => Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await Bun.sleep(50);
  }
  throw new Error("timed out");
}

let taskId = "";
const tree = (path = "") => call("GET", `/api/tasks/${taskId}/files/tree?path=${encodeURIComponent(path)}`);
const content = (path: string) => call("GET", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`);

beforeAll(async () => {
  const ok = await fetch(`${base}/auth/local?token=test-token`, { redirect: "manual" });
  cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
  const project = (await call("POST", "/api/projects", { path: repo })).body;
  taskId = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "changed" })).body.id;
});

test("lists folders first, hides .git, and gives sizes", async () => {
  const { status, body } = await tree();
  expect(status).toBe(200);
  const names = body.entries.map((e: any) => e.name);
  expect(names).not.toContain(".git");
  expect(names.slice(0, 1)).toEqual(["src"]);
  expect(body.entries.find((e: any) => e.name === "README.md")).toMatchObject({ type: "file", size: 6, path: "README.md" });
  expect(body.entries.find((e: any) => e.name === "escape-dir")).toMatchObject({ type: "file", size: null });

  const nested = (await tree("src")).body;
  expect(nested.entries.map((e: any) => [e.name, e.type])).toEqual([
    ["lib", "dir"],
    ["index.ts", "file"],
  ]);
  expect(nested.entries[0].path).toBe("src/lib");
});

test("lists every file for the finder, with new files and without ignored or deleted ones", async () => {
  const worktree = (await call("GET", `/api/tasks/${taskId}`)).body.worktree as string;
  writeFileSync(join(worktree, ".gitignore"), "ignored/\n");
  mkdirSync(join(worktree, "ignored"), { recursive: true });
  writeFileSync(join(worktree, "ignored/skip.ts"), "");
  writeFileSync(join(worktree, "src/new.ts"), "");
  rmSync(join(worktree, "big.txt"));
  try {
    const { status, body } = await call("GET", `/api/tasks/${taskId}/files/list`);
    expect(status).toBe(200);
    expect(body.truncated).toBe(false);
    expect(body.files).toContain("src/lib/util.ts");
    expect(body.files).toContain("src/new.ts");
    expect(body.files).toContain(".gitignore");
    expect(body.files).not.toContain("ignored/skip.ts");
    expect(body.files).not.toContain("big.txt");
    expect(body.files).toEqual([...body.files].sort());
  } finally {
    rmSync(join(worktree, ".gitignore"));
    rmSync(join(worktree, "ignored"), { recursive: true });
    rmSync(join(worktree, "src/new.ts"));
    await git(worktree, ["checkout", "--", "big.txt"]);
  }
});

test("reads text files and flags binary and large ones without sending them", async () => {
  expect((await content("src/lib/util.ts")).body).toMatchObject({ kind: "text", content: "export const y = 2;\n", path: "src/lib/util.ts" });
  expect((await content("inside.ts")).body).toMatchObject({ kind: "text", content: "export const x = 1;\n" });
  const bin = (await content("logo.bin")).body;
  expect(bin.kind).toBe("binary");
  expect(bin.content).toBeUndefined();
  const big = (await content("big.txt")).body;
  expect(big).toMatchObject({ kind: "large", size: 1024 * 1024 + 1 });
  expect(big.content).toBeUndefined();
  expect((await content("src")).status).toBe(400);
  expect((await content("nope.ts")).status).toBe(400);
});

test("refuses paths that leave the worktree or reach into .git", async () => {
  for (const path of ["../secret.txt", "src/../../secret.txt", "/etc/passwd", "escape.txt", "escape-dir/secret.txt", ".git/config"]) {
    const res = await content(path);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("top secret");
  }
  for (const path of ["..", "escape-dir", ".git"]) expect((await tree(path)).status).toBe(400);
});

test("marks files the task changed against its base branch, including committed checkpoints", async () => {
  expect((await tree()).body.entries.some((e: any) => e.change)).toBe(false);
  const permission = await until(async () =>
    ((await call("GET", `/api/tasks/${taskId}/events`)).body as any[]).find((e) => e.type === "permission"),
  );
  await call("POST", `/api/tasks/${taskId}/permission`, { requestId: permission.requestId, optionId: "allow" });
  await until(async () => ((await call("GET", `/api/tasks/${taskId}`)).body.status === "idle" ? true : undefined));

  const entries = (await tree()).body.entries;
  expect(entries.find((e: any) => e.name === "notes.txt").change).toBe("A");
  expect(entries.find((e: any) => e.name === "README.md").change).toBeUndefined();
  expect((await content("notes.txt")).body).toMatchObject({ kind: "text", content: "changed\n", change: "A" });

  writeFileSync(join(root, "data/worktrees", taskId, "src/lib/util.ts"), "export const y = 3;\n");
  expect((await tree()).body.entries.find((e: any) => e.name === "src").change).toBe("M");
  expect((await tree("src/lib")).body.entries.find((e: any) => e.name === "util.ts").change).toBe("M");
});

const worktreeFile = (path: string) => join(root, "data/worktrees", taskId, path);
const save = (path: string, body: { content: string; baseVersion: string | null }) =>
  call("PUT", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`, body);

test("saves a text file when its version still matches, and reads report the new version", async () => {
  const before = (await content("src/index.ts")).body;
  expect(before.version).toMatch(/^[0-9a-f]{32}$/);
  const res = await save("src/index.ts", { content: "export const x = 10;\r\n", baseVersion: before.version });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ path: "src/index.ts", size: 22, change: "M" });
  expect(readFileSync(worktreeFile("src/index.ts"), "utf8")).toBe("export const x = 10;\r\n");
  const after = (await content("src/index.ts")).body;
  expect(after).toMatchObject({ content: "export const x = 10;\r\n", version: res.body.version, change: "M" });
  expect(after.version).not.toBe(before.version);
  const link = (await content("inside.ts")).body;
  expect((await save("inside.ts", { content: "export const x = 11;\n", baseVersion: link.version })).status).toBe(200);
  expect(lstatSync(worktreeFile("inside.ts")).isSymbolicLink()).toBe(true);
  expect(readFileSync(worktreeFile("src/index.ts"), "utf8")).toBe("export const x = 11;\n");
});

test("refuses a save with a stale version with 409 and leaves the file alone", async () => {
  const opened = (await content("README.md")).body;
  writeFileSync(worktreeFile("README.md"), "changed by the agent\n");
  const res = await save("README.md", { content: "my edit\n", baseVersion: opened.version });
  expect(res.status).toBe(409);
  expect(res.body.error).toContain("changed since you opened it");
  expect(readFileSync(worktreeFile("README.md"), "utf8")).toBe("changed by the agent\n");
  expect((await save("README.md", { content: "my edit\n", baseVersion: res.body.version })).status).toBe(200);
  expect(readFileSync(worktreeFile("README.md"), "utf8")).toBe("my edit\n");
});

test("creates a new file only when it does not exist yet", async () => {
  expect((await save("src/lib/new.ts", { content: "export {};\n", baseVersion: null })).body).toMatchObject({ path: "src/lib/new.ts", change: "A" });
  expect(readFileSync(worktreeFile("src/lib/new.ts"), "utf8")).toBe("export {};\n");
  const again = await save("src/lib/new.ts", { content: "overwritten\n", baseVersion: null });
  expect(again.status).toBe(409);
  expect(readFileSync(worktreeFile("src/lib/new.ts"), "utf8")).toBe("export {};\n");
  expect((await save("missing/dir/a.ts", { content: "", baseVersion: null })).status).toBe(200);
  expect(readFileSync(worktreeFile("missing/dir/a.ts"), "utf8")).toBe("");
});

test("refuses writes that leave the worktree or reach into .git, and changes nothing outside", async () => {
  const outside = () => [readFileSync(join(root, "secret.txt"), "utf8"), readdirSync(root).sort().join(",")];
  const before = outside();
  const gitConfig = readFileSync(join(repo, ".git/config"), "utf8");
  const paths = [
    "../secret.txt",
    "../pwned.txt",
    "src/../../pwned.txt",
    "/etc/pwned.txt",
    join(root, "pwned.txt"),
    ".git/config",
    ".git/pwned",
    ".git",
    "src/.git",
    "escape.txt",
    "escape-dir/secret.txt",
    "escape-dir/pwned.txt",
    "escape-dir/repo/README.md",
    "escape-dir/newdir/pwned.txt",
    "newdir/../../pwned.txt",
    ".git/newdir/pwned",
    "newdir/.git/pwned",
  ];
  for (const path of paths) {
    for (const baseVersion of [null, "x"]) {
      const res = await save(path, { content: "pwned\n", baseVersion });
      expect([path, res.status]).toEqual([path, 400]);
    }
  }
  expect(outside()).toEqual(before);
  expect(existsSync("/etc/pwned.txt")).toBe(false);
  expect(readFileSync(join(repo, ".git/config"), "utf8")).toBe(gitConfig);
  expect(existsSync(worktreeFile("src/.git"))).toBe(false);
  expect(existsSync(worktreeFile("newdir"))).toBe(false);
});

test("refuses to save over binary or large files, or with a bad body", async () => {
  const bin = readFileSync(worktreeFile("logo.bin"));
  const res = await save("logo.bin", { content: "text now", baseVersion: "x" });
  expect(res.status).toBe(400);
  expect(res.body.error).toContain("binary");
  expect(readFileSync(worktreeFile("logo.bin"))).toEqual(bin);
  expect((await save("big.txt", { content: "small", baseVersion: "x" })).status).toBe(400);
  expect((await save("src", { content: "x", baseVersion: "x" })).status).toBe(400);
  expect((await call("PUT", `/api/tasks/${taskId}/files/content?path=README.md`, { baseVersion: "x" })).status).toBe(400);
});

test("a closed task refuses writes", async () => {
  const project = (await call("GET", "/api/projects")).body[0];
  const closed = (await call("POST", "/api/tasks", { projectId: project.id, agentId: "fake", prompt: "x" })).body.id;
  const wt = join(root, "data/worktrees", closed);
  await until(async () => (existsSync(join(wt, "README.md")) ? true : undefined));
  await call("POST", `/api/tasks/${closed}/discard`);
  const res = await call("PUT", `/api/tasks/${closed}/files/content?path=README.md`, { content: "late\n", baseVersion: null });
  expect(res.status).toBe(400);
  expect(res.body.error).toContain("closed");
  expect(existsSync(join(wt, "README.md"))).toBe(false);
});

const remove = (path: string) => call("DELETE", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`);
const move = (from: string, to: string) => call("PATCH", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(from)}`, { to });

test("renames and moves files and folders, creating folders and never replacing a file", async () => {
  mkdirSync(worktreeFile("mv/inner"), { recursive: true });
  writeFileSync(worktreeFile("mv/a.txt"), "a\n");
  writeFileSync(worktreeFile("mv/b.txt"), "b\n");
  writeFileSync(worktreeFile("mv/inner/c.txt"), "c\n");

  expect((await move("mv/a.txt", "mv/renamed.txt")).body).toEqual({ path: "mv/renamed.txt" });
  expect(existsSync(worktreeFile("mv/a.txt"))).toBe(false);
  expect(readFileSync(worktreeFile("mv/renamed.txt"), "utf8")).toBe("a\n");

  expect((await move("mv/renamed.txt", "mv/new/deep/a.txt")).status).toBe(200);
  expect(readFileSync(worktreeFile("mv/new/deep/a.txt"), "utf8")).toBe("a\n");

  const taken = await move("mv/b.txt", "mv/new/deep/a.txt");
  expect([taken.status, taken.body.error]).toEqual([400, "mv/new/deep/a.txt already exists"]);
  expect(readFileSync(worktreeFile("mv/new/deep/a.txt"), "utf8")).toBe("a\n");
  expect(readFileSync(worktreeFile("mv/b.txt"), "utf8")).toBe("b\n");

  expect((await move("mv/inner", "mv/inner/sub")).status).toBe(400);
  expect((await move("mv/inner", "moved-inner")).status).toBe(200);
  expect(readFileSync(worktreeFile("moved-inner/c.txt"), "utf8")).toBe("c\n");
  expect((await move("mv/missing.txt", "mv/x.txt")).status).toBe(400);
});

test("deletes files and folders, and a symlink as the link only", async () => {
  writeFileSync(worktreeFile("gone.txt"), "x\n");
  expect((await remove("gone.txt")).status).toBe(200);
  expect(existsSync(worktreeFile("gone.txt"))).toBe(false);
  expect((await remove("gone.txt")).status).toBe(400);

  expect((await remove("moved-inner")).status).toBe(200);
  expect(existsSync(worktreeFile("moved-inner"))).toBe(false);

  expect((await remove("escape.txt")).status).toBe(200);
  expect((await remove("escape-dir")).status).toBe(200);
  expect(readFileSync(join(root, "secret.txt"), "utf8")).toBe("top secret\n");
  expect(existsSync(join(root, "repo"))).toBe(true);
});

test("refuses deletes and renames that leave the worktree or touch .git", async () => {
  symlinkSync(root, worktreeFile("escape-again"));
  const outside = () => readdirSync(root).sort().join(",");
  const before = outside();
  for (const path of ["", ".", "..", "../secret.txt", "src/../../secret.txt", "/etc/hosts", ".git", ".git/config", "src/.git", "escape-again/secret.txt", "escape-again/repo"])
    expect([path, (await remove(path)).status]).toEqual([path, 400]);
  for (const to of ["../pwned.txt", "/tmp/pwned.txt", ".git/pwned", "new/.git/x", "escape-again/pwned.txt", "escape-again/new/pwned.txt", "src/../../pwned.txt"])
    expect([to, (await move("README.md", to)).status]).toEqual([to, 400]);
  expect((await move(".git", "git-copy")).status).toBe(400);
  expect((await move("escape-again/secret.txt", "stolen.txt")).status).toBe(400);
  expect(outside()).toEqual(before);
  expect(readFileSync(join(root, "secret.txt"), "utf8")).toBe("top secret\n");
  expect(existsSync(worktreeFile("README.md"))).toBe(true);
  expect(existsSync(worktreeFile("new"))).toBe(false);
  expect(existsSync(join(repo, ".git/config"))).toBe(true);
});
