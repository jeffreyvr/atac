import { useSyncExternalStore } from "react";

export type Action = "search" | "find" | "newThread" | "settings" | "sidebar" | "tabFeed" | "tabReview" | "tabPreview" | "tabFiles" | "tabTerminal" | "findFile";

export type Combo = string;

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

export const actions: { id: Action; label: string; description: string; default: Combo }[] = [
  { id: "search", label: "Search threads", description: "Find a thread by title or project.", default: "Mod+K" },
  { id: "find", label: "Find in thread", description: "In a thread's chat, search its messages.", default: "Mod+F" },
  { id: "newThread", label: "New thread", description: "Go to the start screen with the cursor in the prompt.", default: "Mod+Alt+N" },
  { id: "settings", label: "Open settings", description: "This window.", default: "Mod+I" },
  { id: "sidebar", label: "Toggle sidebar", description: "Hide or show the thread list.", default: "Mod+B" },
  // Not plain Mod+1 to 5: browsers keep those for switching their own tabs.
  { id: "tabFeed", label: "Thread: chat", description: "In a thread, show its conversation.", default: "Mod+Alt+1" },
  { id: "tabReview", label: "Thread: review", description: "In a thread, show its changes.", default: "Mod+Alt+2" },
  { id: "tabPreview", label: "Thread: preview", description: "In a thread, show its running app.", default: "Mod+Alt+3" },
  { id: "tabFiles", label: "Thread: files", description: "In a thread, browse its worktree.", default: "Mod+Alt+4" },
  { id: "tabTerminal", label: "Thread: terminal", description: "In a thread, open its terminal.", default: "Mod+Alt+5" },
  { id: "findFile", label: "Thread: find a file", description: "In a thread, search its files by name and open one.", default: "Mod+P" },
];

export const TAB_FOR_ACTION = { tabFeed: "feed", tabReview: "review", tabPreview: "preview", tabFiles: "files", tabTerminal: "terminal" } as const;

const KEY = "atac.keybindings";
const listeners = new Set<() => void>();

function read(): Record<Action, Combo> {
  let saved: Partial<Record<Action, Combo>> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {}
  return Object.fromEntries(actions.map((a) => [a.id, typeof saved[a.id] === "string" ? saved[a.id] : a.default])) as Record<Action, Combo>;
}

let current = read();

export function setBinding(action: Action, combo: Combo) {
  current = { ...current, [action]: combo };
  const changed = Object.fromEntries(actions.filter((a) => current[a.id] !== a.default).map((a) => [a.id, current[a.id]]));
  localStorage.setItem(KEY, JSON.stringify(changed));
  listeners.forEach((l) => l());
}

export function resetBindings() {
  localStorage.removeItem(KEY);
  current = read();
  listeners.forEach((l) => l());
}

export function useBindings(): Record<Action, Combo> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

export const bindings = () => current;

export function comboOf(e: KeyboardEvent): Combo | null {
  if (!(isMac ? e.metaKey : e.ctrlKey) || ["Meta", "Control", "Alt", "Shift"].includes(e.key)) return null;
  // `code` keeps Alt and Shift from turning the key into another character (Alt+K is ˚ on a Mac).
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return ["Mod", e.altKey && "Alt", e.shiftKey && "Shift", key].filter(Boolean).join("+");
}

export function actionFor(e: KeyboardEvent): Action | null {
  const combo = comboOf(e);
  return combo ? (actions.find((a) => current[a.id] === combo)?.id ?? null) : null;
}

export function formatCombo(combo: Combo): string {
  const parts = combo.split("+");
  if (isMac) return parts.map((p) => ({ Mod: "⌘", Alt: "⌥", Shift: "⇧" })[p] ?? p).join("");
  return parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
}
