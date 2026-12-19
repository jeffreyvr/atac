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

const sizes = {
  sm: { box: "size-4 rounded text-[8px]", image: "p-px *:rounded-[3px]" },
  md: { box: "size-5 rounded-md text-[9px]", image: "p-0.5 *:rounded" },
  lg: { box: "size-8 rounded-lg text-xs", image: "p-1 *:rounded" },
};

export function tint(name: string) {
  const color = `oklch(0.65 0.1 ${hue(name)})`;
  return {
    background: `color-mix(in oklch, var(--hover) 92%, ${color})`,
    color: `color-mix(in oklch, var(--muted) 82%, ${color})`,
  };
}

export function ProjectIcon({ project, size = "md" }: { project: Pick<Project, "name" | "icon">; size?: keyof typeof sizes }) {
  const [broken, setBroken] = useState(false);
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden border border-border ${sizes[size].box}`;
  if (project.icon && !broken)
    return (
      <span aria-hidden className={`${box} ${sizes[size].image}`}>
        <img src={project.icon} alt="" className="size-full object-contain" onError={() => setBroken(true)} />
      </span>
    );
  return (
    <span aria-hidden className={`${box} leading-none font-semibold tracking-tight`} style={tint(project.name)}>
      {initials(project.name)}
    </span>
  );
}
