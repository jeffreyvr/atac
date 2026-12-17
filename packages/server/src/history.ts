import type { HistoryPage, TaskEvent } from "@atac/shared";
import { forClient } from "./event-images.ts";
import type { TaskManager } from "./tasks.ts";

/** A page stops at whichever limit it reaches first, so a first paint stays small even when a few events are large. */
export const PAGE_LIMITS = { events: 400, bytes: 256 * 1024 };

const chunkKind = (e: TaskEvent) =>
  e.type === "update" && (e.update.sessionUpdate === "agent_message_chunk" || e.update.sessionUpdate === "agent_thought_chunk") ? e.update.sessionUpdate : null;

/**
 * The newest events between `after` and `before`, as the web app draws them, oldest first. `before` in the result is
 * the cursor for the next older page, or null when the page reaches back to `after` (the start of the thread when
 * `after` is 0). A page doesn't start partway through a streamed message: it reads back to that message's first chunk.
 */
export function historyPage(
  tasks: Pick<TaskManager, "eventsBackward">,
  taskId: string,
  range: { after?: number; before?: number } = {},
  limits = PAGE_LIMITS,
): HistoryPage {
  const events: TaskEvent[] = [];
  let bytes = 0;
  let full = false;
  for (const raw of tasks.eventsBackward(taskId, range)) {
    const event = forClient(taskId, raw);
    if (!event) continue;
    const oldest = events.at(-1);
    if (full && !(oldest && chunkKind(oldest) && chunkKind(oldest) === chunkKind(event))) {
      return { events: events.reverse(), before: oldest!.seq };
    }
    events.push(event);
    bytes += JSON.stringify(event).length;
    full ||= events.length >= limits.events || bytes >= limits.bytes;
  }
  return { events: events.reverse(), before: null };
}
