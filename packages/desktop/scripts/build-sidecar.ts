// Tauri looks the sidecar up by the Rust target triple, so the file name carries it.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

if (!Bun.which("rustc")) {
  console.error("The desktop app needs Rust. Install it from https://rustup.rs, open a new terminal, and run this again.");
  process.exit(1);
}
// `rustc -vV` prints "host: <triple>" on every Rust version; `--print host-tuple` needs Rust 1.84 or newer.
const triple = (await Bun.$`rustc -vV`.text()).match(/^host: (\S+)$/m)![1];
const out = join(import.meta.dir, "../src-tauri/binaries", `atac-${triple}${process.platform === "win32" ? ".exe" : ""}`);
mkdirSync(join(out, ".."), { recursive: true });
await Bun.$`bun build --compile --minify ${join(import.meta.dir, "../../server/src/index.ts")} --outfile ${out}`;
console.log(`Built ${out}`);
