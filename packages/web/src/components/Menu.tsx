import { useEffect, useRef, useState, type ReactNode } from "react";

export function Menu({
  trigger,
  children,
  align = "end",
  side = "bottom",
}: {
  trigger: (props: { open: boolean; toggle(): void }) => ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: "start" | "end";
  side?: "top" | "bottom";
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const close = () => setOpen(false);
  return (
    <div ref={root} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div
          role="menu"
          className={`absolute z-50 min-w-56 rounded-lg border border-border bg-elevated p-1 shadow-lg shadow-black/10 ${align === "end" ? "right-0" : "left-0"} ${side === "bottom" ? "top-full mt-2" : "bottom-full mb-2"}`}
        >
          {typeof children === "function" ? children(close) : children}
        </div>
      )}
    </div>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 pt-1.5 pb-1 text-xs font-medium text-subtle">{children}</div>;
}

export function MenuItem({
  icon,
  children,
  onClick,
  active,
  danger,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick(): void;
  active?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm [&_svg]:text-muted transition-colors hover:bg-hover ${danger ? "text-danger hover:bg-danger/10" : active ? "text-fg" : "text-muted hover:text-fg"}`}
    >
      {icon}
      <span className="flex-1">{children}</span>
    </button>
  );
}

export function MenuSeparator() {
  return <div className="-mx-1 my-1 h-px bg-border" />;
}
