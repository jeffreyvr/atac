import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Paperclip, type LucideIcon } from "lucide-react";

export type TerminalKey = "esc" | "tab" | "ctrl" | "up" | "down" | "left" | "right" | "|" | "~" | "/" | "-";

const keys: { key: TerminalKey; label: string; icon?: LucideIcon }[] = [
  { key: "esc", label: "Esc" },
  { key: "tab", label: "Tab" },
  { key: "ctrl", label: "Ctrl" },
  { key: "left", label: "Left", icon: ArrowLeft },
  { key: "up", label: "Up", icon: ArrowUp },
  { key: "down", label: "Down", icon: ArrowDown },
  { key: "right", label: "Right", icon: ArrowRight },
  { key: "|", label: "|" },
  { key: "~", label: "~" },
  { key: "/", label: "/" },
  { key: "-", label: "-" },
];

const keyClass = "flex h-9 min-w-9 shrink-0 items-center justify-center rounded-md px-2.5 text-[13px] font-medium transition-colors select-none";

export function TerminalKeys({ ctrl, onKey, onAttach }: { ctrl: boolean; onKey(key: TerminalKey): void; onAttach?(): void }) {
  return (
    <div className="safe-bottom flex shrink-0 gap-1 overflow-x-auto border-t border-border bg-surface px-2 pt-2 [scrollbar-width:none]">
      {onAttach && (
        <>
          <button type="button" aria-label="Attach files" title="Attach files" tabIndex={-1} onClick={onAttach} className={`${keyClass} bg-hover text-fg active:bg-border-strong`}>
            <Paperclip className="size-4" strokeWidth={2} />
          </button>
          <div className="mx-0.5 my-2 w-px shrink-0 bg-border" />
        </>
      )}
      {keys.map(({ key, label, icon: Icon }) => {
        const active = key === "ctrl" && ctrl;
        return (
          <button
            key={key}
            type="button"
            aria-label={label}
            aria-pressed={key === "ctrl" ? ctrl : undefined}
            tabIndex={-1}
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onKey(key)}
            className={`${keyClass} ${
              active ? "bg-accent text-accent-fg" : "bg-hover text-fg active:bg-border-strong"
            }`}
          >
            {Icon ? <Icon className="size-4" strokeWidth={2} /> : label}
          </button>
        );
      })}
    </div>
  );
}
