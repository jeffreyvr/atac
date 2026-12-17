import type { Project, Task } from "@atac/shared";
import { finishedUnseen } from "../seen.ts";
import { ProjectIcon } from "./ProjectIcon.tsx";

export type Signal = "running" | "waiting" | "error" | "done";

const DOT: Record<Exclude<Signal, "running">, string> = { waiting: "bg-warning", error: "bg-danger", done: "bg-fg" };
const SAID: Record<Signal, string> = { running: "Working", waiting: "Needs you", error: "Error", done: "Finished" };
const RANK: Signal[] = ["waiting", "error", "running", "done"];

export function taskSignal(task: Task): Signal | null {
  if (task.status === "running" || task.status === "waiting" || task.status === "error") return task.status;
  return finishedUnseen(task) ? "done" : null;
}

export function strongestSignal(tasks: Task[]): Signal | null {
  const signals = new Set(tasks.map(taskSignal));
  return RANK.find((s) => signals.has(s)) ?? null;
}

const RING = { sm: { box: 16, rx: 4 }, md: { box: 20, rx: 6 } };

export function SignalIcon({ project, signal, size = "sm" }: { project: Pick<Project, "name" | "icon">; signal: Signal | null; size?: keyof typeof RING }) {
  const ring = RING[size];
  return (
    <span className="relative flex shrink-0">
      <ProjectIcon project={project} size={size} />
      {signal === "running" && (
        <svg aria-hidden viewBox={`0 0 ${ring.box} ${ring.box}`} className="absolute inset-0 size-full text-fg">
          <rect x="0.5" y="0.5" width={ring.box - 1} height={ring.box - 1} rx={ring.rx - 0.5} pathLength={1} fill="none" stroke="currentColor" strokeOpacity="0.45" strokeLinecap="round" className="signal-run" />
        </svg>
      )}
      {signal && signal !== "running" && <span aria-hidden className={`absolute -top-1 -right-1 size-2 rounded-full ring-2 ring-bg ${DOT[signal]}`} />}
      {signal && <span className="sr-only">{SAID[signal]}</span>}
    </span>
  );
}

export function SignalMark({ signal }: { signal: Signal | null }) {
  if (!signal) return null;
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center" title={SAID[signal]} role="status">
      {signal === "running" ? (
        <svg aria-hidden viewBox="0 0 14 14" className="size-3 text-fg">
          <circle cx="7" cy="7" r="5.5" pathLength={1} fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1.25" />
          <circle cx="7" cy="7" r="5.5" pathLength={1} fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.25" strokeLinecap="round" className="signal-run" />
        </svg>
      ) : (
        <span aria-hidden className={`size-2 rounded-full ${DOT[signal]}`} />
      )}
      <span className="sr-only">{SAID[signal]}</span>
    </span>
  );
}
