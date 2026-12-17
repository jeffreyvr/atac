import type { Project } from "@atac/shared";
import { useState } from "react";

export function initials(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const letters = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0]?.[0] ?? "?");
  return letters.toUpperCase();
}

export function hue(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return (h >>> 0) % 360;
}

const sizes = { sm: "size-4 rounded text-[8px]", md: "size-5 rounded-md text-[9px]", lg: "size-8 rounded-lg text-xs" };
const insets = { sm: "p-px", md: "p-0.5", lg: "p-1" };

export function tint(name: string) {
  const color = `oklch(0.65 0.1 ${hue(name)})`;
  return {
    background: `color-mix(in oklch, var(--hover) 92%, ${color})`,
    color: `color-mix(in oklch, var(--muted) 82%, ${color})`,
  };
}

export function ProjectIcon({ project, size = "md" }: { project: Pick<Project, "name" | "icon">; size?: keyof typeof sizes }) {
  const [broken, setBroken] = useState(false);
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden border border-border ${sizes[size]}`;
  if (project.icon && !broken)
    return (
      <span aria-hidden className={`${box} ${insets[size]}`}>
        <img src={project.icon} alt="" className="size-full object-contain" onError={() => setBroken(true)} />
      </span>
    );
  return (
    <span aria-hidden className={`${box} font-semibold tracking-tight`} style={tint(project.name)}>
      {initials(project.name)}
    </span>
  );
}
