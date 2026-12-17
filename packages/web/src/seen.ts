import type { Task } from "@atac/shared";

const KEY = "atac.seen";

type Seen = { since: number; tasks: Record<string, number> };

function read(): Seen {
  try {
    const seen = JSON.parse(localStorage.getItem(KEY) ?? "") as Seen;
    if (typeof seen.since === "number" && seen.tasks) return seen;
  } catch {}
  const fresh = { since: Date.now(), tasks: {} };
  localStorage.setItem(KEY, JSON.stringify(fresh));
  return fresh;
}

export function markSeen(taskId: string) {
  const seen = read();
  seen.tasks[taskId] = Date.now();
  localStorage.setItem(KEY, JSON.stringify(seen));
}

export function finishedUnseen(task: Task): boolean {
  const seen = read();
  return task.status === "idle" && task.updatedAt > (seen.tasks[task.id] ?? seen.since);
}
