import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { tones, type Tone } from "./Alert.tsx";

type Message = { id: number; text: string; tone: Tone };

const SHOWN_MS = 6000;
let messages: Message[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function set(next: Message[]) {
  messages = next;
  for (const l of listeners) l();
}

const replacingSameText = (message: Message) => [...messages.filter((m) => m.text !== message.text), message];

export function flash(text: string, tone: Tone = "danger") {
  set(replacingSameText({ id: nextId++, text, tone }));
}

const dismiss = (id: number) => set(messages.filter((m) => m.id !== id));

export function Flashes() {
  const shown = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => messages,
  );
  return createPortal(
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:items-end"
    >
      {shown.map((m) => (
        <FlashMessage key={m.id} message={m} />
      ))}
    </div>,
    document.body,
  );
}

function FlashMessage({ message }: { message: Message }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => dismiss(message.id), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [message.id, paused]);
  const { icon: Icon, className } = tones[message.tone];
  return (
    <button
      type="button"
      role={message.tone === "danger" ? "alert" : "status"}
      title="Dismiss"
      onClick={() => dismiss(message.id)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="pointer-events-auto w-full max-w-sm cursor-pointer overflow-hidden rounded-lg bg-elevated text-left shadow-lg ring-1 ring-border animate-[flash-in_150ms_ease-out]"
    >
      <div className={`flex items-start gap-2 px-3 py-2.5 text-sm ${className}`}>
        <Icon className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1 break-words">{message.text}</div>
      </div>
    </button>
  );
}
