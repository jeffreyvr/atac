import { afterAll, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { git } from "../src/git.ts";
import { frontMatter, parseSource, scanSource, Skills } from "../src/skills.ts";

const root = mkdtempSync(join(tmpdir(), "atac-skills-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function skill(dir: string, name: string, description = `Does ${name}`) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody\n`);
}

function marketplace(dir: string) {
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin/marketplace.json"), JSON.stringify({ name: "m", plugins: [{ name: "p", source: "./plugins/p" }] }));
  mkdirSync(join(dir, "plugins/p/.claude-plugin"), { recursive: true });
  writeFileSync(join(dir, "plugins/p/.claude-plugin/plugin.json"), JSON.stringify({ name: "p" }));
  skill(join(dir, "plugins/p/skills/alpha"), "alpha");
  skill(join(dir, "plugins/p/skills/beta"), "beta");
  mkdirSync(join(dir, "plugins/p/agents"), { recursive: true });
  writeFileSync(join(dir, "plugins/p/hooks.json"), "{}");
  skill(join(dir, "plugins/p/grok/skills/alpha"), "alpha");
}

test("parses sources", () => {
  expect(parseSource("michael-denyer/pstack-claude")).toEqual({ url: "https://github.com/michael-denyer/pstack-claude", ref: null, subpath: "", label: "michael-denyer/pstack-claude" });
  expect(parseSource("https://github.com/anthropics/skills/tree/main/skills/pdf")).toMatchObject({ url: "https://github.com/anthropics/skills", ref: "main", subpath: "skills/pdf" });
  expect(parseSource("https://github.com/a/b.git/")).toMatchObject({ url: "https://github.com/a/b", subpath: "" });
  expect(() => parseSource("git@github.com:a/b.git")).toThrow();
  expect(() => parseSource("http://example.com/a")).toThrow();
  expect(parseSource("https://github.com/a/b/tree/main/x/../../y").subpath).toBe("");
});

test("reads front matter", () => {
  expect(frontMatter("---\nname: x\ndescription: >\n  one\n  two\n---\n")).toEqual({ name: "x", description: "one two" });
  expect(frontMatter('---\nname: "y"\n---')).toEqual({ name: "y" });
  expect(frontMatter("no front matter")).toEqual({});
});

test("finds skills in a marketplace, a skills folder, and loose folders", () => {
  const m = join(root, "scan-market");
  marketplace(m);
  const found = scanSource(m);
  expect(found.skills.map((s) => s.name)).toEqual(["alpha", "beta"]);
  expect(found.skills[0]!.dir).toEndWith("plugins/p/skills/alpha");
  expect(found.claudeOnly.sort()).toEqual(["hooks", "subagents"]);

  const loose = join(root, "scan-loose");
  skill(join(loose, "tools/gamma"), "gamma");
  skill(join(loose, "node_modules/x"), "nope");
  expect(scanSource(loose).skills.map((s) => s.name)).toEqual(["gamma"]);

  const single = join(root, "scan-single");
  skill(single, "solo");
  expect(scanSource(single).skills.map((s) => s.name)).toEqual(["solo"]);

  const escape = join(root, "scan-escape");
  mkdirSync(join(escape, "skills"), { recursive: true });
  symlinkSync(join(root, "scan-single"), join(escape, "skills/outside"));
  expect(scanSource(escape).skills).toEqual([]);
});

test("links enabled skills into every agent's folder and leaves the user's alone", async () => {
  const home = join(root, "home");
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  const db = openDb(join(data, "atac.db"));
  const skills = new Skills(db, join(data, "skills"), home);

  const clone = join(data, "skills/sources/m");
  marketplace(clone);
  await git(clone, ["init", "-q"]);
  await git(clone, ["add", "-A"]);
  await git(clone, ["commit", "-q", "-m", "init"]);
  db.run("INSERT INTO skill_sources (id, url, ref, subpath, created_at, updated_at) VALUES ('m', 'https://github.com/o/m', NULL, '', 1, 1)");

  skill(join(home, ".agents/skills/beta"), "beta", "mine");
  skills.sync();

  for (const dir of [".claude/skills", ".agents/skills"]) expect(readlinkSync(join(home, dir, "alpha"))).toEndWith("sources/m/plugins/p/skills/alpha");
  expect(lstatSync(join(home, ".claude/skills/beta")).isSymbolicLink()).toBe(true);
  expect(lstatSync(join(home, ".agents/skills/beta")).isSymbolicLink()).toBe(false);

  let [source] = await skills.list();
  expect(source!.label).toBe("o/m");
  expect(source!.commit).not.toBe("");
  expect(source!.skills.find((s) => s.name === "beta")!.conflict).toBe("~/.agents/skills/beta");

  [source] = await skills.setEnabled("m", "alpha", false);
  expect(source!.skills.find((s) => s.name === "alpha")!.enabled).toBe(false);
  expect(existsSync(join(home, ".claude/skills/alpha"))).toBe(false);

  await skills.setEnabled("m", undefined, true);
  expect(existsSync(join(home, ".claude/skills/alpha"))).toBe(true);

  rmSync(join(home, ".claude/skills"), { recursive: true });
  symlinkSync(join(home, ".agents/skills"), join(home, ".claude/skills"));
  skills.sync();
  [source] = await skills.list();
  expect(source!.skills.find((s) => s.name === "alpha")!.conflict).toBeUndefined();

  expect(await skills.remove("m")).toEqual([]);
  expect(existsSync(join(home, ".agents/skills/alpha"))).toBe(false);
  expect(existsSync(join(home, ".agents/skills/beta/SKILL.md"))).toBe(true);
  expect(existsSync(clone)).toBe(false);
});
