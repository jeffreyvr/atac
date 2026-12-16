import { statSync } from "node:fs";
import { join } from "node:path";

const CANDIDATES = [
  "public/favicon.svg",
  "public/favicon.png",
  "public/favicon.ico",
  "app/icon.svg",
  "app/icon.png",
  "app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "src/app/favicon.ico",
  "static/favicon.svg",
  "static/favicon.png",
  "static/favicon.ico",
  "favicon.svg",
  "favicon.png",
  "favicon.ico",
  "public/apple-touch-icon.png",
];

const MAX_BYTES = 512 * 1024;

export function findProjectIcon(projectPath: string): { file: string; mtime: number } | null {
  for (const rel of CANDIDATES) {
    const file = join(projectPath, rel);
    try {
      const stat = statSync(file);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_BYTES) return { file, mtime: Math.floor(stat.mtimeMs) };
    } catch {}
  }
  return null;
}
