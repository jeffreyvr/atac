import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentStore, presetInstallLine } from "../src/agents.ts";
import { openDb } from "../src/db.ts";

const root = mkdtempSync(join(tmpdir(), "atac-agents-"));
afterAll(() => {
  chmodSync(join(root, "readonly"), 0o755);
  rmSync(root, { recursive: true, force: true });
});

const tools = join(root, "tools");
mkdirSync(tools);
const fakeInstall = (dir: string) =>
  `bin=codex; case "$*" in *codex-acp*) bin=codex-acp;; esac; mkdir -p "${dir}" && printf '#!/bin/sh\\n' >"${dir}/$bin" && chmod +x "${dir}/$bin"`;
const fakeNpm = `#!/bin/sh
if [ "$1" = prefix ]; then echo "$FAKE_PREFIX"; exit; fi
[ "$1 $2 $3" = "install -g --prefix" ] || exit 2
${fakeInstall("$4/bin")}`;
const fakeBun = `#!/bin/sh\n${fakeInstall("$HOME/.bun/bin")}`;
mkdirSync(join(tools, "npm"));
mkdirSync(join(tools, "bun"));
writeFileSync(join(tools, "npm/npm"), fakeNpm, { mode: 0o755 });
writeFileSync(join(tools, "bun/bun"), fakeBun, { mode: 0o755 });
mkdirSync(join(tools, "coreutils-only"));
for (const cmd of ["sh", "mkdir", "chmod", "dirname"]) symlinkSync(Bun.which(cmd)!, join(tools, "coreutils-only", cmd));
mkdirSync(join(root, "readonly"));
chmodSync(join(root, "readonly"), 0o555);

function setup(name: string, opts: { prefix?: string; tools: string[] }) {
  const home = join(root, name);
  mkdirSync(home);
  const proc = Bun.spawnSync([Bun.which("bash")!, "-c", `${presetInstallLine("codex")} && command -v codex-acp >/dev/null && command -v codex`], {
    env: { HOME: home, FAKE_PREFIX: opts.prefix ?? "", PATH: [...opts.tools, "coreutils-only"].map((t) => join(tools, t)).join(":") },
  });
  return { home, exitCode: proc.exitCode, found: proc.stdout.toString().trim(), stderr: proc.stderr.toString() };
}

test("installs into npm's global folder when it is writable, and puts its bin on PATH", () => {
  const prefix = join(root, "npm-prefix");
  const r = setup("writable", { prefix, tools: ["npm"] });
  expect(r.stderr).toBe("");
  expect(r.found).toBe(join(prefix, "bin/codex"));
});

test.skipIf(process.getuid?.() === 0)("installs into ~/.local when npm's global folder isn't writable", () => {
  const r = setup("readonly-home", { prefix: join(root, "readonly/usr"), tools: ["npm"] });
  expect(r.found).toBe(join(r.home, ".local/bin/codex"));
  expect(existsSync(join(root, "readonly/usr"))).toBe(false);
});

test("uses bun when there is no npm", () => {
  const r = setup("bun-only", { tools: ["bun"] });
  expect(r.found).toBe(join(r.home, ".bun/bin/codex"));
});

test("skips the install when the CLI and its adapter are already on PATH", () => {
  mkdirSync(join(tools, "present"));
  for (const bin of ["codex", "codex-acp"]) writeFileSync(join(tools, "present", bin), "#!/bin/sh\n", { mode: 0o755 });
  const r = setup("present", { prefix: join(root, "unused"), tools: ["npm", "present"] });
  expect(r.found).toBe(join(tools, "present/codex"));
  expect(existsSync(join(root, "unused"))).toBe(false);
});

test("installs only the adapter when the CLI is already on PATH", () => {
  mkdirSync(join(tools, "cli-only"));
  writeFileSync(join(tools, "cli-only/codex"), "#!/bin/sh\n", { mode: 0o755 });
  const prefix = join(root, "adapter-prefix");
  const r = setup("cli-only", { prefix, tools: ["npm", "cli-only"] });
  expect(r.found).toBe(join(tools, "cli-only/codex"));
  expect(existsSync(join(prefix, "bin/codex-acp"))).toBe(true);
  expect(existsSync(join(prefix, "bin/codex"))).toBe(false);
});

test("update reinstalls the CLI and its adapter even when both are already on PATH", () => {
  mkdirSync(join(tools, "update-present"));
  for (const bin of ["codex", "codex-acp"]) writeFileSync(join(tools, "update-present", bin), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
  const store = new AgentStore(openDb(join(root, "update.db")), join(root, "update-probe"));
  store.add({ preset: "codex" });
  const prefix = join(root, "update-prefix");
  const proc = Bun.spawnSync([Bun.which("bash")!, "-c", store.updateCommand("codex")], {
    env: { HOME: join(root, "update-home"), FAKE_PREFIX: prefix, PATH: ["npm", "update-present", "coreutils-only"].map((t) => join(tools, t)).join(":") },
  });
  expect(proc.exitCode).toBe(0);
  expect(existsSync(join(prefix, "bin/codex"))).toBe(true);
  expect(existsSync(join(prefix, "bin/codex-acp"))).toBe(true);
});

test("Claude Code has no update command because ATAC bundles it", () => {
  const store = new AgentStore(openDb(join(root, "claude.db")), join(root, "claude-probe"));
  store.add({ preset: "claude" });
  expect(() => store.updateCommand("claude")).toThrow("Update this agent from a terminal on the server");
});

test("says to install Node.js when there is neither npm nor bun", () => {
  const r = setup("neither", { tools: [] });
  expect(r.exitCode).not.toBe(0);
});

test("signs in to Codex and Antigravity without a localhost callback or a browser on the server when the user's browser is elsewhere", () => {
  const store = new AgentStore(openDb(join(root, "state.db")), join(root, "probe"));
  for (const preset of ["codex", "antigravity", "grok"]) store.add({ preset });
  const login = (id: string, remote: boolean) => store.setupCommand(id, remote).split(" && ").at(-1);
  expect([login("codex", false), login("codex", true)]).toEqual(["codex login", "codex login --device-auth"]);
  expect([login("antigravity", false), login("antigravity", true)]).toEqual(["agy login", "agy login --no-browser"]);
  expect(login("grok", true)).toBe("grok");
});

test("installs Antigravity with its install script and puts ~/.local/bin on PATH for the sign-in that follows", () => {
  const home = join(root, "antigravity");
  const bin = join(tools, "fake-curl");
  mkdirSync(home);
  mkdirSync(bin);
  writeFileSync(join(bin, "agy-install.sh"), `mkdir -p "$HOME/.local/bin" && printf '#!/bin/sh\\n' >"$HOME/.local/bin/agy" && chmod +x "$HOME/.local/bin/agy"\n`);
  writeFileSync(join(bin, "curl"), `#!/bin/sh\necho "$2" >"$HOME/curl-url"\ncat "${join(bin, "agy-install.sh")}"\n`, { mode: 0o755 });
  for (const cmd of ["bash", "cat", "printf"]) symlinkSync(Bun.which(cmd)!, join(bin, cmd));
  const proc = Bun.spawnSync([Bun.which("bash")!, "-c", `${presetInstallLine("antigravity")} && command -v agy`], {
    env: { HOME: home, PATH: [bin, join(tools, "coreutils-only")].join(":") },
  });
  expect(proc.stderr.toString()).toBe("");
  expect(readFileSync(join(home, "curl-url"), "utf8").trim()).toBe("https://antigravity.google/cli/install.sh");
  expect(proc.stdout.toString().trim()).toBe(join(home, ".local/bin/agy"));
});

test("still lists an agent whose preset ATAC removed, says so when it starts, and removes it", () => {
  const db = openDb(join(root, "removed-preset.db"));
  const store = new AgentStore(db, join(root, "probe"));
  db.run("INSERT INTO agents (id, name, preset, command, defaults, created_at) VALUES ('gemini', 'Gemini CLI', 'gemini', NULL, '{}', 0)");
  expect(store.list().find((a) => a.id === "gemini")).toMatchObject({ name: "Gemini CLI", preset: "gemini", command: null });
  expect(store.get("gemini").command).toBeNull();
  expect(() => store.spec("gemini")).toThrow("ATAC no longer supports Gemini CLI");
  expect(() => store.setupCommand("gemini", false)).toThrow("Set this agent up from a terminal");
  store.remove("gemini");
  expect(store.list().some((a) => a.id === "gemini")).toBe(false);
});
