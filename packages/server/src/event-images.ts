import type { TaskEvent } from "@atac/shared";

type Block = { type: string; data?: string; mimeType?: string; resource?: { blob?: string; mimeType?: string | null; uri?: string }; _meta?: Record<string, unknown> };
type Image = { data: string; mimeType: string };
type ToolContent = { type: string; content?: Block };

function blocks(event: TaskEvent): Block[] {
  if (event.type !== "update") return [];
  const u = event.update as { sessionUpdate: string; content?: unknown };
  if (u.sessionUpdate === "agent_message_chunk") return u.content ? [u.content as Block] : [];
  if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")
    return ((u.content as ToolContent[] | null | undefined) ?? []).flatMap((c) => (c.type === "content" && c.content ? [c.content] : []));
  return [];
}

function image(b: Block): Image | null {
  if (b.type === "image" && b.data) return { data: b.data, mimeType: b.mimeType ?? "image/png" };
  if (b.type === "resource" && b.resource?.blob && b.resource.mimeType?.startsWith("image/")) return { data: b.resource.blob, mimeType: b.resource.mimeType };
  return null;
}

const stripped = (b: Block, href: string): Block =>
  b.type === "image"
    ? { ...b, data: "", _meta: { ...b._meta, atacHref: href } }
    : { ...b, resource: { ...b.resource, blob: "" }, _meta: { ...b._meta, atacHref: href } };

const shownUpdates = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);

/** A tool's text output, diffs and terminals stay on the server: the feed shows a tool's title, status and files only. */
function fileBlock(b: Block): Block[] {
  if (b.type === "image" || b.type === "resource_link") return [b];
  if (b.type !== "resource" || !b.resource?.uri) return [];
  // An embedded file shows as a link to its path; its text or bytes aren't drawn (images were already swapped for links).
  return [{ ...b, resource: { uri: b.resource.uri, mimeType: b.resource.mimeType, blob: "" } }];
}

/**
 * The event as the web app needs it, or null when the app doesn't draw it. Inline images become links to
 * `/api/tasks/:id/events/:seq/images/:n`, and a tool call keeps only what its feed row shows; its raw input and
 * output often run to megabytes over a long thread.
 */
export function forClient(taskId: string, event: TaskEvent): TaskEvent | null {
  if (event.type === "permission") {
    const { toolCallId, title, kind } = event.toolCall;
    return { ...event, toolCall: { toolCallId, title, kind } };
  }
  if (event.type !== "update") return event;
  if (event.update.sessionUpdate === "usage_update") {
    const { used, size } = event.update;
    return { ...event, update: { sessionUpdate: "usage_update", used, size } };
  }
  const u = event.update as Record<string, unknown> & { sessionUpdate: string; content?: unknown };
  if (!shownUpdates.has(u.sessionUpdate)) return null;
  let n = 0;
  const swap = (b: Block) => (image(b) ? stripped(b, `/api/tasks/${taskId}/events/${event.seq}/images/${n++}`) : b);
  if (u.sessionUpdate === "agent_message_chunk") return blocks(event).some(image) ? { ...event, update: { ...u, content: swap(u.content as Block) } as typeof event.update } : event;
  if (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") return event;
  const content = Array.isArray(u.content)
    ? (u.content as ToolContent[]).flatMap((c) => (c.type === "content" && c.content ? fileBlock(swap(c.content)) : [])).map((content) => ({ type: "content", content }))
    : u.content;
  const update: Record<string, unknown> = { sessionUpdate: u.sessionUpdate, toolCallId: u.toolCallId };
  for (const key of ["title", "kind", "status"]) if (u[key] !== undefined) update[key] = u[key];
  if (content !== undefined) update.content = content;
  return { ...event, update } as TaskEvent;
}

export function eventImage(event: TaskEvent | null, n: number): Response | null {
  const img = event ? (blocks(event).map(image).filter(Boolean) as Image[])[n] : undefined;
  if (!img) return null;
  return new Response(Buffer.from(img.data, "base64"), {
    headers: { "content-type": img.mimeType, "cache-control": "private, max-age=31536000, immutable" },
  });
}
