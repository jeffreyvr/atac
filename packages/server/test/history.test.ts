import type { TaskEvent, TaskEventData } from "@atac/shared";
import { expect, test } from "bun:test";
import { forClient } from "../src/event-images.ts";
import { historyPage } from "../src/history.ts";

/** Stands in for the events table: the same range and order as `TaskManager.eventsBackward`. */
function store(data: TaskEventData[]) {
  const events = data.map((d, i) => ({ seq: i + 1, ts: 0, ...d }) as TaskEvent);
  return {
    events,
    *eventsBackward(_taskId: string, { after = 0, before = Number.MAX_SAFE_INTEGER } = {}) {
      for (const e of [...events].reverse()) if (e.seq > after && e.seq < before) yield e;
    },
  };
}

const chunk = (text: string): TaskEventData => ({ type: "update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const prompt = (text: string): TaskEventData => ({ type: "prompt", text });
const tool = (id: string, output: string): TaskEventData => ({
  type: "update",
  update: {
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    status: "completed",
    rawInput: { command: "cat big.log" },
    rawOutput: output,
    content: [
      { type: "content", content: { type: "text", text: output } },
      { type: "diff", path: "/x", oldText: output, newText: output },
      { type: "content", content: { type: "image", data: "aGk=", mimeType: "image/png" } },
    ],
    _meta: { claudeCode: { toolResponse: output } },
  },
});

test("a tool's output stays on the server, and its images become links", () => {
  const huge = "x".repeat(100_000);
  const shown = forClient("t1", { seq: 7, ts: 0, ...tool("a", huge) } as TaskEvent)!;
  expect(JSON.stringify(shown).length).toBeLessThan(500);
  expect(shown).toMatchObject({
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "a",
      status: "completed",
      content: [{ type: "content", content: { type: "image", data: "", _meta: { atacHref: "/api/tasks/t1/events/7/images/0" } } }],
    },
  });
});

test("updates the web app doesn't use aren't sent, and usage keeps only the context window", () => {
  const commands = { seq: 1, ts: 0, type: "update", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } as unknown as TaskEvent;
  expect(forClient("t1", commands)).toBeNull();
  const usage = {
    seq: 2,
    ts: 0,
    type: "update",
    update: { sessionUpdate: "usage_update", used: 1, size: 2, _meta: { "_claude/rateLimit": { unifiedWindows: { five_hour: { utilization: 0.2 } } } } },
  } as unknown as TaskEvent;
  expect(forClient("t1", usage)).toEqual({ seq: 2, ts: 0, type: "update", update: { sessionUpdate: "usage_update", used: 1, size: 2 } } as unknown as TaskEvent);
  const message = { seq: 3, ts: 0, ...chunk("hi") } as TaskEvent;
  expect(forClient("t1", message)).toEqual(message);
});

test("pages walk back through the whole thread without gaps or repeats", () => {
  const s = store(Array.from({ length: 50 }, (_, i) => (i % 10 === 0 ? prompt(`p${i}`) : i % 3 === 0 ? tool(`t${i}`, "out") : prompt(`q${i}`))));
  const seen: number[] = [];
  let page = historyPage(s, "t1", {}, { events: 8, bytes: Infinity });
  expect(page.events.at(-1)!.seq).toBe(50);
  for (;;) {
    expect(page.events.length).toBeLessThanOrEqual(8);
    seen.unshift(...page.events.map((e) => e.seq));
    if (page.before === null) break;
    page = historyPage(s, "t1", { before: page.before }, { events: 8, bytes: Infinity });
  }
  expect(seen).toEqual(s.events.map((e) => e.seq));
});

test("a page starts at the beginning of a streamed message, not partway through", () => {
  const s = store([prompt("go"), ...Array.from({ length: 20 }, (_, i) => chunk(`w${i} `))]);
  const page = historyPage(s, "t1", {}, { events: 5, bytes: Infinity });
  expect(page.events.length).toBe(20);
  expect(page.before).toBe(2);
  expect(historyPage(s, "t1", { before: 2 }).events.map((e) => e.type)).toEqual(["prompt"]);
});

test("a page stops at its byte budget", () => {
  const s = store(Array.from({ length: 20 }, () => prompt("y".repeat(1000))));
  const page = historyPage(s, "t1", {}, { events: 100, bytes: 5000 });
  expect(page.events.length).toBe(5);
  expect(page.before).toBe(16);
});

test("a catch-up after a cursor says whether it reached back to it", () => {
  const s = store(Array.from({ length: 30 }, (_, i) => prompt(`p${i}`)));
  const limits = { events: 10, bytes: Infinity };
  expect(historyPage(s, "t1", { after: 25 }, limits)).toEqual({ events: s.events.slice(25), before: null });
  expect(historyPage(s, "t1", { after: 5 }, limits).before).toBe(21);
});
