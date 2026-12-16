import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, chmodSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "./errors.ts";

const CHROME_IMAGE = "zenika/alpine-chrome:124";

export function findChrome(): string | null {
  const candidates = [
    process.env.ATAC_CHROME,
    ...["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"].map((b) => Bun.which(b)),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ...downloaded(join(homedir(), ".cache/ms-playwright"), (d) => [join(d, "chrome-linux/chrome"), join(d, "chrome-linux64/chrome")]),
    ...downloaded(join(homedir(), ".agent-browser/browsers"), (d) => [join(d, "chrome")]),
  ];
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
}

function downloaded(root: string, paths: (dir: string) => string[]): string[] {
  try {
    return readdirSync(root)
      .sort()
      .reverse()
      .flatMap((d) => paths(join(root, d)));
  } catch {
    return [];
  }
}

const chromeArgs = (width: number, height: number, out: string) => [
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  "--no-first-run",
  "--no-default-browser-check",
  "--force-device-scale-factor=1",
  `--window-size=${width},${height}`,
  "--virtual-time-budget=5000",
  `--screenshot=${out}`,
];

async function run(cmd: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: (out + err).trim().split("\n").slice(-3).join(" ") };
}

export async function captureScreenshot(target: {
  local: string;
  container: { network: string; url: string } | null;
  width: number;
  height: number;
}): Promise<Uint8Array> {
  const dir = mkdtempSync(join(tmpdir(), "atac-shot-"));
  try {
    const chrome = findChrome();
    if (chrome) {
      const out = join(dir, "shot.png");
      // Chrome refuses its sandbox as root, which is common in containers and on servers.
      const sandbox = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
      const r = await run([chrome, ...sandbox, `--user-data-dir=${join(dir, "profile")}`, ...chromeArgs(target.width, target.height, out), target.local], 60_000);
      if (existsSync(out)) return readFileSync(out);
      throw new UserError(`Chrome did not take the screenshot (exit ${r.code}): ${r.out}`);
    }
    if (!target.container) throw new UserError("No Chrome is installed on the ATAC server, and the preview isn't on a Docker network ATAC can join");
    // The container's user writes into the mounted folder.
    chmodSync(dir, 0o777);
    const r = await run(
      ["docker", "run", "--rm", "--network", target.container.network, "-v", `${dir}:/out`, CHROME_IMAGE, "--no-sandbox", ...chromeArgs(target.width, target.height, "/out/shot.png"), target.container.url],
      180_000,
    );
    if (existsSync(join(dir, "shot.png"))) return readFileSync(join(dir, "shot.png"));
    throw new UserError(`The Chrome container did not take the screenshot (exit ${r.code}): ${r.out}. Install Chrome or Chromium on the ATAC server, or set ATAC_CHROME.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
