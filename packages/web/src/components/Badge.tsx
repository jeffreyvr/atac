import type { TaskStatus } from "@atac/shared";

const labels: Record<TaskStatus, string> = {
  running: "Working",
  waiting: "Needs you",
  idle: "Ready",
  error: "Error",
  merged: "Merged",
  discarded: "Discarded",
};

export function StatusDot({ status }: { status: TaskStatus }) {
  if (status === "running")
    return (
      <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 shrink-0 animate-[spin_1.4s_linear_infinite] text-muted">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.5" />
        <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  const dot = {
    waiting: "bg-warning",
    error: "bg-danger",
    idle: "bg-subtle",
    merged: "bg-subtle/50",
    discarded: "bg-subtle/50",
  }[status];
  return (
    <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
      <span className={`size-1.5 rounded-full ${dot}`} />
    </span>
  );
}

export function StatusBadge({ status, compact }: { status: TaskStatus; compact?: boolean }) {
  const tone = status === "waiting" ? "text-warning" : status === "error" ? "text-danger" : "text-muted";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap ${tone}`} title={labels[status]} role="status">
      <StatusDot status={status} />
      {compact ? <span className="sr-only">{labels[status]}</span> : labels[status]}
    </span>
  );
}
