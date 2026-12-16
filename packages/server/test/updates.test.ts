import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { git } from "../src/git.ts";
import type { TaskManager } from "../src/tasks.ts";
import { newer, Updater } from "../src/updates.ts";

const root = mkdtempSync(join(tmpdir(), "atac-updates-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const origin = join(root, "origin");
mkdirSync(origin);
await git(origin, ["init", "-q", "-b", "main"]);
// Like the real repo: the first release was tagged v0.1.0, later ones have no v.
const release = async (version: string, tag: string) => {
  writeFileSync(join(origin, "package.json"), JSON.stringify({ name: "atac", version }));
  await git(origin, ["add", "-A"]);
  await git(origin, ["commit", "-q", "-m", `Release ${version}`]);
  await git(origin, ["tag", tag]);
};
await release("0.1.0", "v0.1.0");
await release("0.2.0", "0.2.0");
await git(origin, ["commit", "-q", "--allow-empty", "-m", "Unreleased work"]);

async function install(name: string) {
  const app = join(root, name);
  await git(root, ["clone", "-q", origin, app]);
  await git(app, ["checkout", "-q", "v0.1.0"]);
  const dataDir = join(root, `${name}-data`);
  mkdirSync(dataDir);
  return { app, dataDir, db: openDb(join(dataDir, "atac.db")) };
}
const head = async (app: string) => (await git(app, ["rev-parse", "HEAD"])).trim();

function runner(failBuild = false) {
  const ran: string[] = [];
  const run = async (cmd: string[], cwd: string) => {
    if (cmd[0] === "git") {
      const proc = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
      return { code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() };
    }
    ran.push(cmd.slice(1).join(" "));
    return { code: failBuild && cmd.includes("build") ? 1 : 0, out: failBuild ? "vite: error" : "" };
  };
  return { ran, run };
}

function tasks() {
  let status = "idle";
  const listeners: { onTask(t: unknown): void }[] = [];
  const fake = {
    listTasks: () => [{ status }],
    subscribe: (l: { onTask(t: unknown): void }) => (listeners.push(l), () => void listeners.splice(listeners.indexOf(l), 1)),
    set(next: string) {
      status = next;
      for (const l of [...listeners]) l.onTask({ status });
    },
  };
  return fake as unknown as TaskManager & { set(s: string): void };
}

const githubWithTag = (tag: string) => (async (url: string) => {
  if (url.endsWith("/releases/latest")) return Response.json({ tag_name: tag, body: "## What's new\n- Things", html_url: "https://github.com/x/releases/v0.2.0" });
  if (url.includes("/compare/")) return Response.json({ ahead_by: 3, html_url: "https://github.com/x/compare", commits: [{ sha: "aaaaaaa1", commit: { message: "Release 0.2.0\n\nbody" } }, { sha: "bbbbbbb2", commit: { message: "Unreleased work" } }] });
  return new Response(null, { status: 404 });
}) as typeof fetch;
const github = githubWithTag("0.2.0");

test("versions compare by number, not text", () => {
  expect(newer("0.10.0", "0.9.0")).toBe(true);
  expect(newer("v1.0.0", "0.99.9")).toBe(true);
  expect(newer("0.2.0", "0.2.0")).toBe(false);
  expect(newer("0.1.9", "0.2.0")).toBe(false);
});

test("an update waits for agents, moves to the new release, backs up the data, and restarts", async () => {
  const { app, dataDir, db } = await install("ok");
  const from = await head(app);
  const t = tasks();
  const { ran, run } = runner();
  let exited = null as number | null;
  const u = new Updater(db, dataDir, t, { appDir: app, install: "service", fetch: github, run, exit: (c) => (exited = c), autoCheck: false });

  expect(u.state()).toMatchObject({ version: "0.1.0", channel: "stable", available: false });
  expect((await u.check()).latest).toEqual({ version: "0.2.0", notes: "## What's new\n- Things", url: "https://github.com/x/releases/v0.2.0", download: null });
  expect(u.state().available).toBe(true);

  t.set("running");
  expect(u.start().status).toBe("waiting");
  await Bun.sleep(50);
  expect(await head(app)).toBe(from);
  t.set("idle");
  for (let i = 0; i < 100 && exited === null; i++) await Bun.sleep(20);

  expect(exited).toBe(75);
  expect(u.state().status).toBe("restarting");
  expect(JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version).toBe("0.2.0");
  expect((await git(app, ["log", "-1", "--format=%s"])).trim()).toBe("Release 0.2.0");
  expect(ran).toEqual(["install --frozen-lockfile", "run build"]);
  expect(existsSync(join(dataDir, "atac.db.pre-update"))).toBe(true);
  const marker = JSON.parse(readFileSync(join(dataDir, "update.json"), "utf8"));
  expect(marker).toMatchObject({ from, to: await head(app), fromVersion: "0.1.0", toVersion: "0.2.0" });

  const next = new Updater(db, dataDir, t, { appDir: app, install: "service", fetch: github, run, autoCheck: false });
  expect(next.state()).toMatchObject({ version: "0.2.0", last: { from: "0.1.0", to: "0.2.0", result: "updated" } });
  expect(existsSync(join(dataDir, "update.json"))).toBe(false);
});

test("an update finds the release tag with or without a v", async () => {
  const { app, dataDir, db } = await install("vtag");
  let exited = null as number | null;
  const u = new Updater(db, dataDir, tasks(), { appDir: app, install: "service", fetch: githubWithTag("v0.2.0"), run: runner().run, exit: (c) => (exited = c), autoCheck: false });
  await u.check();
  u.start();
  for (let i = 0; i < 100 && exited === null && u.state().status !== "failed"; i++) await Bun.sleep(20);
  expect(u.state().error).toBeNull();
  expect(exited).toBe(75);
  expect(JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version).toBe("0.2.0");
});

test("a failed build goes back to the version that was running", async () => {
  const { app, dataDir, db } = await install("broken");
  const from = await head(app);
  const { run } = runner(true);
  let exited = false;
  const u = new Updater(db, dataDir, tasks(), { appDir: app, install: "service", fetch: github, run, exit: () => (exited = true), autoCheck: false });
  await u.check();
  u.start();
  for (let i = 0; i < 100 && u.state().status === "updating"; i++) await Bun.sleep(20);
  expect(u.state().status).toBe("failed");
  expect(u.state().error).toContain("Building the web app failed");
  expect(await head(app)).toBe(from);
  expect(exited).toBe(false);
  expect(existsSync(join(dataDir, "update.json"))).toBe(false);
});

test("the main channel follows new commits, and a checkout the user manages only reports them", async () => {
  const { app, dataDir, db } = await install("source");
  const { run } = runner();
  const u = new Updater(db, dataDir, tasks(), { appDir: app, install: "checkout", fetch: github, run, autoCheck: false });
  const state = await u.setChannel("main");
  expect(state).toMatchObject({ channel: "main", available: true, latest: { version: "bbbbbbb", notes: "- Unreleased work\n- Release 0.2.0" } });
  expect(() => u.start()).toThrow("checkout you manage");
  await expect(u.setChannel("nightly")).rejects.toThrow();

  writeFileSync(join(dataDir, "update-rolled-back.json"), JSON.stringify({ fromVersion: "0.1.0", toVersion: "0.2.0", at: 1 }));
  const back = new Updater(db, dataDir, tasks(), { appDir: app, install: "checkout", fetch: github, run, autoCheck: false });
  expect(back.state().last).toEqual({ from: "0.1.0", to: "0.2.0", result: "rolled-back", at: 1 });
});

test("the Mac app follows releases and points at the new app to download", async () => {
  const { app, dataDir, db } = await install("desktop");
  const withDmg = (async () =>
    Response.json({
      tag_name: "v0.2.0",
      body: "",
      html_url: "https://github.com/x/releases/v0.2.0",
      assets: [
        { name: "notes.txt", browser_download_url: "https://github.com/x/notes.txt" },
        { name: "ATAC.dmg", browser_download_url: "https://github.com/x/ATAC.dmg" },
      ],
    })) as unknown as typeof fetch;
  const u = new Updater(db, dataDir, tasks(), { appDir: app, install: "desktop", fetch: withDmg, run: runner().run, autoCheck: false });
  expect(await u.check()).toMatchObject({ channel: "stable", available: true, latest: { download: "https://github.com/x/ATAC.dmg" } });
  await expect(u.setChannel("main")).rejects.toThrow("releases only");
  expect(() => u.start()).toThrow("The Mac app updates itself");
});
