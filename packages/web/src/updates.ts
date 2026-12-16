import type { UpdateChannel, UpdateState } from "@atac/shared";
import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api.ts";

let state: UpdateState | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let restartingFrom: string | null = null;

function set(next: UpdateState) {
  state = next;
  listeners.forEach((l) => l());
}

async function refresh() {
  if (timer) clearTimeout(timer);
  try {
    const next = await api.update();
    if (restartingFrom && next.commit !== restartingFrom) return location.reload();
    set(next);
    if (next.status === "restarting") restartingFrom = next.commit;
  } catch {
  }
  const active = restartingFrom || (state && ["waiting", "updating", "restarting"].includes(state.status));
  timer = setTimeout(refresh, active ? 1500 : 3600_000);
}

export function useUpdate(): UpdateState | null {
  useEffect(() => {
    if (!state && !timer) void refresh();
  }, []);
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
}

export async function updateAction(action: "check" | "start" | "cancel" | UpdateChannel) {
  const next =
    action === "check" ? await api.checkUpdate() : action === "start" ? await api.startUpdate() : action === "cancel" ? await api.cancelUpdate() : await api.setUpdateChannel(action);
  set(next);
  void refresh();
}
