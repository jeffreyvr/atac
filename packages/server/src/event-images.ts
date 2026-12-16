import type { TaskEvent } from "@atac/shared";

type Block = { type: string; data?: string; mimeType?: string; resource?: { blob?: string; mimeType?: string | null; uri?: string }; _meta?: Record<string, unknown> };
type Image = { data: string; mimeType: string };

function blocks(event: TaskEvent): Block[] {
  if (event.type !== "update") return [];
  const u = event.update as { sessionUpdate: string; content?: unknown };
  if (u.sessionUpdate === "agent_message_chunk") return u.content ? [u.content as Block] : [];
  if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")
    return ((u.content as { type: string; content?: Block }[] | null | undefined) ?? []).flatMap((c) => (c.type === "content" && c.content ? [c.content] : []));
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

export function forClient(taskId: string, event: TaskEvent): TaskEvent {
  if (event.type !== "update") return event;
  const u = event.update as Record<string, unknown> & { sessionUpdate: string; content?: unknown };
  const meta = u._meta as { claudeCode?: { toolResponse?: unknown } } | undefined;
  const copies = "rawOutput" in u || meta?.claudeCode?.toolResponse !== undefined;
  if (!copies && !blocks(event).some(image)) return event;
  let n = 0;
  const swap = (b: Block) => (image(b) ? stripped(b, `/api/tasks/${taskId}/events/${event.seq}/images/${n++}`) : b);
  const { rawOutput: _, ...rest } = u;
  if (meta?.claudeCode?.toolResponse !== undefined) {
    const { toolResponse: __, ...claudeCode } = meta.claudeCode;
    rest._meta = { ...meta, claudeCode };
  }
  const update =
    u.sessionUpdate === "agent_message_chunk"
      ? { ...rest, content: u.content && swap(u.content as Block) }
      : { ...rest, content: Array.isArray(u.content) ? u.content.map((c: { type: string; content?: Block }) => (c.type === "content" && c.content ? { ...c, content: swap(c.content) } : c)) : u.content };
  return { ...event, update } as TaskEvent;
}

export function eventImage(event: TaskEvent | null, n: number): Response | null {
  const img = event ? (blocks(event).map(image).filter(Boolean) as Image[])[n] : undefined;
  if (!img) return null;
  return new Response(Buffer.from(img.data, "base64"), {
    headers: { "content-type": img.mimeType, "cache-control": "private, max-age=31536000, immutable" },
  });
}
