#!/usr/bin/env bun
import qrcode from "qrcode-terminal";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Auth } from "./auth.ts";
import { openState, startServer } from "./server.ts";
import { VERSION } from "./updates.ts";

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    host: { type: "string", default: process.env.ATAC_HOST ?? "127.0.0.1" },
    port: { type: "string", default: process.env.ATAC_PORT ?? "7420" },
    "data-dir": { type: "string", default: process.env.ATAC_DATA_DIR ?? join(homedir(), ".atac") },
    origin: { type: "string", default: process.env.ATAC_ORIGIN },
    "preview-domain": { type: "string", default: process.env.ATAC_PREVIEW_DOMAIN },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
  },
});

const command = positionals[0] ?? "serve";
const dataDir = resolve(values["data-dir"]!);
const origins = values.origin?.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
const port = Number(values.port);

if (values.version) {
  console.log(VERSION);
  process.exit(0);
}

if (values.help || !["serve", "pair"].includes(command)) {
  console.log(`atac: Agent Terminal And Code

Usage:
  atac [serve]   Start the server (default)
  atac pair      Print a one-time code that lets a new device add its passkey
  atac update    Update to the newest version (installed with install.sh)
  atac --version Print the version

Options:
  --host <addr>       Address to listen on (default 127.0.0.1, env ATAC_HOST)
  --port <n>          Port (default 7420, env ATAC_PORT)
  --data-dir <dir>    Where ATAC keeps its database and worktrees (default ~/.atac, env ATAC_DATA_DIR)
  --origin <url,...>  Public URLs you open ATAC at, such as https://atac.tail1234.ts.net (env ATAC_ORIGIN)
  --preview-domain <d> Wildcard domain that points at ATAC, such as preview.example.com, so each
                      task preview gets https://<task>.preview.example.com (env ATAC_PREVIEW_DOMAIN)`);
  process.exit(values.help ? 0 : 1);
}

function printPairing(code: string) {
  const base = origins?.[0] ?? `http://localhost:${port}`;
  const url = `${base}/pair#${code}`;
  console.log(`\nPair a device: open ${url}\nor enter code ${code} on the sign-in page. The code works once, for 15 minutes.\n`);
  qrcode.generate(url, { small: true });
  if (!base.startsWith("https:") && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(base))
    console.log("Passkeys need HTTPS or localhost. Set --origin to an https:// URL, for example from `tailscale serve`.\n");
}

if (command === "pair") {
  printPairing(new Auth(openState(dataDir)).createPairingCode());
  process.exit(0);
}

const webDir = process.env.ATAC_WEB_DIR ?? resolve(import.meta.dir, "../../web/dist");
const app = startServer({
  dataDir,
  host: values.host!,
  port,
  origins,
  webDir: existsSync(join(webDir, "index.html")) ? webDir : undefined,
  localToken: process.env.ATAC_LOCAL_TOKEN,
  previewDomain: values["preview-domain"],
});

console.log(`ATAC listening on http://${values.host}:${app.server.port} (data in ${dataDir})`);
if (!app.auth.hasCredentials() && !process.env.ATAC_LOCAL_TOKEN) printPairing(app.auth.createPairingCode());

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    app.stop();
    process.exit(0);
  });
