import { Paperclip, Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { IconButton } from "./Button.tsx";

export type TerminalTab = { id: string; name: string; title?: string | null };

export function TerminalTabs({
  tabs,
  value,
  onSelect,
  onClose,
  onAdd,
  onAttach,
}: {
  tabs: TerminalTab[];
  value: string | undefined;
  onSelect(id: string): void;
  onClose(id: string): void;
  onAdd(): void;
  onAttach?(): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value, tabs.length]);

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-bg pr-2 pl-2 sm:pl-3">
      <div ref={list} role="tablist" aria-label="Terminals" className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((t) => {
          const selected = t.id === value;
          return (
            <div
              key={t.id}
              className={`flex h-8 shrink-0 items-center rounded-md transition-colors ${selected ? "bg-hover text-fg" : "text-muted hover:bg-hover hover:text-fg"}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                title={t.title ? `${t.name}: ${t.title}` : t.name}
                onClick={() => onSelect(t.id)}
                onAuxClick={(e) => e.button === 1 && onClose(t.id)}
                className="flex h-full min-w-0 items-center gap-1.5 rounded-md pr-1 pl-3 text-[13px] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              >
                {t.name}
                {t.title && <span className="hidden max-w-44 truncate font-normal text-subtle sm:inline">{t.title}</span>}
              </button>
              <button
                type="button"
                aria-label={`Close ${t.name}`}
                title={`Close ${t.name}`}
                onClick={() => onClose(t.id)}
                className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-subtle transition-colors outline-none hover:bg-border-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50"
              >
                <X className="size-3.5" strokeWidth={2} />
              </button>
            </div>
          );
        })}
      </div>
      <IconButton icon={Plus} label="New terminal" size="sm" onClick={onAdd} />
      {onAttach && <IconButton icon={Paperclip} label="Attach files" size="sm" onClick={onAttach} />}
    </div>
  );
}
