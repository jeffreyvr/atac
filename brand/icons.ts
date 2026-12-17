// Generates ATAC's logo and icon SVGs from one definition of the Peak: the A from the wordmark
// with its crossbar removed. Run `bun brand/icons.ts`, then render the PNGs (see docs/development.md).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

// The wordmark's A spans x 0–80.27 and y 1.25–61.46, with legs 8.78 wide at the foot.
const BOX = { x: 0, y: 1.25, w: 80.27, h: 60.21 };
const SLOPE = 35.12 / 60.21; // horizontal run of each leg per unit of height

function peak(foot: number): string {
  const apex = 61.46 - (40.135 - foot) / SLOPE;
  return `M0,61.46 L35.12,1.25 H45.15 L80.27,61.46 H${(80.27 - foot).toFixed(2)} L40.135,${apex.toFixed(2)} L${foot},61.46 Z`;
}

/** The mark as used beside the wordmark and in the app. */
export const PEAK = peak(8.78);
/** Heavier legs for the app icon and favicon, so the mark stays crisp at small sizes. */
const PEAK_ICON = peak(12);

// Centers the Peak's bounding box on (cx, cy) at the given width.
function placed(path: string, cx: number, cy: number, width: number, fill: string) {
  const k = width / BOX.w;
  const tx = cx - (BOX.x + BOX.w / 2) * k;
  const ty = cy - (BOX.y + BOX.h / 2) * k;
  return `<path transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${k.toFixed(4)})" d="${path}" fill="${fill}"/>`;
}

// A near-black tile with a soft light behind the mark and a faint edge highlight.
function icon(size: number, tile: { x: number; size: number; radius: number }) {
  const c = tile.x + tile.size / 2;
  const s = tile.size / 824; // proportions are set on the 824px macOS tile
  const edge = tile.radius ? `<rect x="${tile.x + 1.5 * s}" y="${tile.x + 1.5 * s}" width="${tile.size - 3 * s}" height="${tile.size - 3 * s}" rx="${tile.radius - 1.5 * s}" fill="none" stroke="#fff" stroke-opacity=".07" stroke-width="${3 * s}"/>` : "";
  const gs = (61.46 - 1.25) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><defs><radialGradient id="atac-glow" cx="${c}" cy="${c}" r="${420 * s}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#2e3035"/><stop offset=".6" stop-color="#121316"/><stop offset="1" stop-color="#08090b"/></radialGradient><linearGradient id="atac-peak" x1="0" y1="${31.355 - gs}" x2="0" y2="${31.355 + gs}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#d4d4d4"/></linearGradient></defs><rect x="${tile.x}" y="${tile.x}" width="${tile.size}" height="${tile.size}" rx="${tile.radius}" fill="url(#atac-glow)"/>${edge}${placed(PEAK_ICON, c, c, 441 * s, "url(#atac-peak)")}</svg>\n`;
}

const files: Record<string, string> = {
  "brand/logo.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${BOX.x} ${BOX.y} ${BOX.w} ${BOX.h}"><path d="${PEAK}" fill="#fff"/></svg>\n`,
  // macOS draws app icons on an 824px tile inside a 1024px canvas.
  "brand/app-icon.svg": icon(1024, { x: 100, size: 824, radius: 185.4 }),
  "packages/web/public/icon.svg": icon(512, { x: 0, size: 512, radius: 115 }),
  // iOS rounds home screen icons itself, so the touch icon is a plain square.
  "brand/touch-icon.svg": icon(512, { x: 0, size: 512, radius: 0 }),
};

// The desktop app's connect and loading screen inlines the icon, since it loads before any server.
const connect = "packages/desktop/connect/index.html";
const connectHtml = readFileSync(join(root, connect), "utf8");
const logoTag = /<svg class="logo"[^\n]*<\/svg>/;
if (!logoTag.test(connectHtml)) throw new Error(`No <svg class="logo"> in ${connect}`);
files[connect] = connectHtml.replace(logoTag, () => files["packages/web/public/icon.svg"].trim().replace("<svg ", '<svg class="logo" aria-hidden="true" '));

for (const [path, svg] of Object.entries(files)) writeFileSync(join(root, path), svg);
console.log(`Wrote ${Object.keys(files).join(", ")}`);
