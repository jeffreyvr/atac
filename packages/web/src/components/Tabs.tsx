import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function Tabs({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div role="tablist" className={`flex min-w-0 items-end gap-0.5 ${className}`}>
      {children}
    </div>
  );
}

export function Tab({
  active,
  onSelect,
  icon: Icon,
  label,
  lead,
  trailing,
  iconOnPhones,
  shortcut,
  className = "",
}: {
  active: boolean;
  onSelect(): void;
  icon?: LucideIcon;
  label: string;
  lead?: ReactNode;
  trailing?: ReactNode;
  iconOnPhones?: boolean;
  shortcut?: string;
  className?: string;
}) {
  return (
    <div
      className={`relative z-10 -mb-px flex h-9 min-w-0 items-center rounded-t-lg border transition-colors ${
        active ? "border-border border-b-bg bg-bg text-fg" : "border-transparent text-muted hover:text-fg"
      } ${className}`}
    >
      <button
        role="tab"
        aria-selected={active}
        aria-label={label}
        title={shortcut ? `${label} (${shortcut})` : label}
        onClick={onSelect}
        className={`flex h-full min-w-0 flex-1 items-center gap-2 rounded-t-lg text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-[3px] focus-visible:ring-accent/25 ${
          trailing ? "pr-1 pl-3" : "px-3"
        }`}
      >
        {lead ?? (Icon && <Icon className="size-3.5 shrink-0" />)}
        <span className={`truncate ${iconOnPhones && Icon ? "hidden sm:inline" : ""}`}>{label}</span>
      </button>
      {trailing && <span className="flex shrink-0 items-center pr-1">{trailing}</span>}
    </div>
  );
}
