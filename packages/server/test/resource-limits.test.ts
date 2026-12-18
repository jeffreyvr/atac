import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isIdle, overrideYaml, previewIdleMs, previewMemoryLimit, readPreviewConfig } from "../src/previews.ts";
import { TerminalManager, type TerminalClient } from "../src/terminal.ts";

const INSTALL = resolve(import.meta.dir, "../../../install.sh");
const GIB = 1024 ** 3;
const FOUR_GB_DROPLET_MIB = 3915;
const TWO_GB_DROPLET_MIB = 1983;

async function installHelper(fn: string, ...args: number[]): Promise<string> {
  const out = await Bun.$`bash -c ${`source "$0" && ${fn} "$@"`} ${INSTALL} ${args.map(String)}`.text();
  return out.trim();
}

async function until(fn: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

describe("install.sh", () => {
  test("leaves the host 15% of memory, and at least 512 MiB, under the service", async () => {
    expect(await installHelper("memory_limits", FOUR_GB_DROPLET_MIB)).toBe("2937 3328");
    expect(await installHelper("memory_limits", TWO_GB_DROPLET_MIB)).toBe("1273 1471");
    expect(await installHelper("memory_limits", 16384)).toBe("12289 13927");
    expect(await installHelper("memory_limits", 900)).toBe("");
  });

  test("sizes swap to the machine's memory and free disk", async () => {
    expect(await installHelper("swap_gib", FOUR_GB_DROPLET_MIB, 70_000)).toBe("4");
    expect(await installHelper("swap_gib", FOUR_GB_DROPLET_MIB, 14_000)).toBe("2");
    expect(await installHelper("swap_gib", TWO_GB_DROPLET_MIB, 70_000)).toBe("2");
    expect(await installHelper("swap_gib", FOUR_GB_DROPLET_MIB, 10_000)).toBe("");
    expect(await installHelper("swap_gib", 16_000, 70_000)).toBe("");
  });

  test("sourcing it only defines the helpers", async () => {
    expect(await Bun.$`bash -c ${'source "$0"; echo "${OS:-unset} ${APP:-unset}"'} ${INSTALL}`.text()).toMatch(/^\w+ unset\n$/);
  });
});

describe("preview resources", () => {
  test("containers get a quarter of memory, between 512 MiB and 2 GiB, unless ATAC_PREVIEW_MEMORY says otherwise", () => {
    expect(previewMemoryLimit(undefined, 4 * GIB)).toBe("1024m");
    expect(previewMemoryLimit(undefined, 1 * GIB)).toBe("512m");
    expect(previewMemoryLimit(undefined, 64 * GIB)).toBe("2048m");
    expect(previewMemoryLimit("1.5G", 4 * GIB)).toBe("1.5g");
    expect(previewMemoryLimit("off", 4 * GIB)).toBeNull();
    expect(previewMemoryLimit("0", 4 * GIB)).toBeNull();
    expect(previewMemoryLimit("lots", 4 * GIB)).toBe("1024m");
  });

  test("the limit skips services whose Compose file sets their own", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "atac-limits-")));
    writeFileSync(
      join(dir, "compose.yaml"),
      `services:
  web: { image: nginx }
  db: { image: postgres, mem_limit: 2g }
  search: { image: elastic, deploy: { resources: { limits: { memory: 3g } } } }
x-atac:
  preview: { service: web, port: 80 }
`,
    );
    const config = readPreviewConfig(dir)!;
    expect(config.servicesWithOwnMemoryLimit).toEqual(["db", "search"]);
    const publish = new Map([["web", [80]]]);
    const env = { ATAC_PREVIEW_URL: "http://x" };
    const doc = Bun.YAML.parse(overrideYaml(config.services, publish, env, ["API_KEY"], { limit: "1024m", servicesWithOwnMemoryLimit: config.servicesWithOwnMemoryLimit })) as any;
    expect(doc.services.web.mem_limit).toBe("1024m");
    expect(doc.services.db.mem_limit).toBeUndefined();
    expect(doc.services.search.mem_limit).toBeUndefined();
    expect(doc.services.web.environment).toEqual({ API_KEY: "${API_KEY}", ATAC_PREVIEW_URL: "http://x" });
    const unlimited = Bun.YAML.parse(overrideYaml(config.services, publish, env, [], { limit: null, servicesWithOwnMemoryLimit: config.servicesWithOwnMemoryLimit })) as any;
    expect(unlimited.services.web.mem_limit).toBeUndefined();
  });

  test("a running preview stops after 30 quiet minutes, unless a socket is open or its agent is running", () => {
    const idle = previewIdleMs(undefined)!;
    expect(idle).toBe(30 * 60_000);
    expect(previewIdleMs("0")).toBeNull();
    expect(previewIdleMs("5")).toBe(5 * 60_000);
    const now = 10 * idle;
    const quiet = { status: "running", proxiedSockets: 0, lastActive: now - idle };
    expect(isIdle(quiet, false, now, idle)).toBe(true);
    expect(isIdle({ ...quiet, lastActive: now - idle + 1 }, false, now, idle)).toBe(false);
    expect(isIdle({ ...quiet, proxiedSockets: 1 }, false, now, idle)).toBe(false);
    expect(isIdle(quiet, true, now, idle)).toBe(false);
    expect(isIdle({ ...quiet, status: "stopped" }, false, now, idle)).toBe(false);
    expect(isIdle(quiet, false, now, null)).toBe(false);
  });
});

describe("terminal cleanup", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "atac-term-cleanup-")));
  mkdirSync(home, { recursive: true });
  const client = (): TerminalClient & { output: string } => {
    const c = { output: "", send: (d: string | Uint8Array) => void (typeof d !== "string" && (c.output += new TextDecoder().decode(d))) };
    return c;
  };
  const alive = (pid: number) => existsSync(`/proc/${pid}`) && !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));

  test.skipIf(process.platform !== "linux")("closing a terminal ends a job that ignores the hangup", async () => {
    const terms = new TerminalManager(() => home);
    const term = terms.create("t");
    const c = client();
    terms.attach("t", term.id, c, 80, 24);
    // Ignored signals stay ignored across exec, so only SIGKILL ends this sleep.
    terms.input("t", term.id, `bash -c 'trap "" HUP TERM; exec sleep 600' & echo "PID=$!"\r`);
    await until(() => /PID=(\d+)/.test(c.output), 10_000);
    const pid = Number(c.output.match(/PID=(\d+)/)![1]);
    expect(alive(pid)).toBe(true);
    terms.close("t", term.id);
    await until(() => !alive(pid), 10_000);
  }, 20_000);

  test("a terminal made to close when unwatched closes once its last client leaves", async () => {
    const terms = new TerminalManager(() => home);
    const term = terms.create("setup", false, { unwatchedMs: 200 });
    const c = client();
    terms.attach("setup", term.id, c, 80, 24);
    await Bun.sleep(400);
    expect(terms.list("setup").map((t) => t.id)).toEqual([term.id]);
    terms.detach("setup", term.id, c);
    terms.attach("setup", term.id, c, 80, 24);
    terms.detach("setup", term.id, c);
    await until(() => terms.list("setup").length === 0, 5_000);
    terms.shutdown();
  });
});
