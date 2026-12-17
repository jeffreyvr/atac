import type { AgentInfo, ClientMessage, ServerMessage, Task, TaskEvent } from "@atac/shared";
import { useEffect, useState } from "react";

type TaskListener = (task: Task) => void;
/** `page` replaces what the view had with the thread's newest page; `append` continues it. */
export type FeedUpdate = { kind: "page"; events: TaskEvent[]; before: number | null } | { kind: "append"; events: TaskEvent[] };
type EventListener = (update: FeedUpdate) => void;

class Socket {
  private ws: WebSocket | null = null;
  private retry = 0;
  private taskListeners = new Set<TaskListener>();
  private removeListeners = new Set<(taskId: string) => void>();
  private agentListeners = new Set<(agents: AgentInfo[]) => void>();
  private subs = new Map<string, { last: number; listeners: Set<EventListener> }>();
  private connectedListeners = new Set<(c: boolean) => void>();
  connected = false;

  start() {
    if (this.ws) return;
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setConnected(true);
      for (const [taskId, sub] of this.subs) this.send({ type: "subscribe", taskId, after: sub.last });
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data) as ServerMessage;
      if (msg.type === "task") for (const l of this.taskListeners) l(msg.task);
      else if (msg.type === "task_removed") for (const l of this.removeListeners) l(msg.taskId);
      else if (msg.type === "agents") for (const l of this.agentListeners) l(msg.agents);
      else {
        const sub = this.subs.get(msg.taskId);
        if (!sub) return;
        let update: FeedUpdate;
        if (msg.type === "history") {
          update = { kind: "page", events: msg.events, before: msg.before };
          sub.last = msg.events.at(-1)?.seq ?? sub.last;
        } else {
          const events = (msg.type === "catchup" ? msg.events : [msg.event]).filter((e) => e.seq > sub.last);
          if (!events.length && msg.type === "event") return;
          sub.last = events.at(-1)?.seq ?? sub.last;
          update = { kind: "append", events };
        }
        for (const l of sub.listeners) l(update);
      }
    };
    ws.onclose = () => {
      this.ws = null;
      this.setConnected(false);
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.start(), delay);
    };
  }

  private setConnected(c: boolean) {
    this.connected = c;
    for (const l of this.connectedListeners) l(c);
  }

  private send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  onTask(l: TaskListener) {
    this.taskListeners.add(l);
    return () => void this.taskListeners.delete(l);
  }

  onTaskRemoved(l: (taskId: string) => void) {
    this.removeListeners.add(l);
    return () => void this.removeListeners.delete(l);
  }

  onAgents(l: (agents: AgentInfo[]) => void) {
    this.agentListeners.add(l);
    return () => void this.agentListeners.delete(l);
  }

  onConnected(l: (c: boolean) => void) {
    this.connectedListeners.add(l);
    return () => void this.connectedListeners.delete(l);
  }

  subscribe(taskId: string, l: EventListener) {
    const sub = { last: 0, listeners: new Set([l]) };
    this.subs.set(taskId, sub);
    this.send({ type: "subscribe", taskId, after: 0 });
    return () => {
      this.subs.delete(taskId);
      this.send({ type: "unsubscribe", taskId });
    };
  }
}

export const socket = new Socket();

export function useConnected() {
  const [c, setC] = useState(socket.connected);
  useEffect(() => socket.onConnected(setC), []);
  return c;
}
