import { useSyncExternalStore } from "react";

export type Mode = "system" | "light" | "dark";
export type Palette = "graphite" | "slate" | "sand";
export type Theme = { mode: Mode; palette: Palette; smooth: boolean; textSize: number };

export const TEXT_SIZES = [0.875, 1, 1.0625, 1.125, 1.25];
const DEFAULT_TEXT_SIZE = 1;

export const textScale = () => TEXT_SIZES[current.textSize]!;

export const palettes: { id: Palette; name: string; swatch: [string, string] }[] = [
  { id: "graphite", name: "Graphite", swatch: ["#0a0a0a", "#f5f5f5"] },
  { id: "slate", name: "Slate", swatch: ["#131519", "#5b9bff"] },
  { id: "sand", name: "Sand", swatch: ["#151311", "#eb8a55"] },
];

const KEY = "atac.theme";
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function read(): Theme {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Theme>;
    return {
      mode: t.mode === "light" || t.mode === "dark" ? t.mode : "system",
      palette: palettes.some((p) => p.id === t.palette) ? t.palette! : "graphite",
      smooth: t.smooth !== false,
      textSize: Number.isInteger(t.textSize) && t.textSize! >= 0 && t.textSize! < TEXT_SIZES.length ? t.textSize! : DEFAULT_TEXT_SIZE,
    };
  } catch {
    return { mode: "system", palette: "graphite", smooth: true, textSize: DEFAULT_TEXT_SIZE };
  }
}

let current = read();
let topColor: "--bg" | "--surface" = "--bg";

function apply() {
  const root = document.documentElement;
  root.dataset.mode = current.mode === "system" ? (systemDark.matches ? "dark" : "light") : current.mode;
  root.dataset.palette = current.palette;
  root.dataset.smooth = String(current.smooth);
  root.style.fontSize = `${TEXT_SIZES[current.textSize]! * 100}%`;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(root).getPropertyValue(topColor).trim());
}

export function setTopColor(color: "--bg" | "--surface") {
  if (color === topColor) return;
  topColor = color;
  apply();
}

apply();
systemDark.addEventListener("change", apply);

export function setTheme(theme: Theme) {
  current = theme;
  localStorage.setItem(KEY, JSON.stringify(theme));
  apply();
  for (const l of listeners) l();
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const theme = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  return [theme, setTheme];
}
