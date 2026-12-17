import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const openDialogs: object[] = [];

export function Dialog({ label, onClose, children, className = "", sheet = false }: { label: string; onClose(): void; children: ReactNode; className?: string; sheet?: boolean }) {
  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  const [self] = useState(() => ({}));
  useEffect(() => {
    openDialogs.push(self);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      openDialogs.splice(openDialogs.indexOf(self), 1);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [self, previous]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && openDialogs.at(-1) === self && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, self]);

  return createPortal(
    <div className={`fixed inset-0 z-50 flex justify-center bg-black/50 sm:items-center sm:p-6 ${sheet ? "items-end" : "items-center"}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`flex w-full flex-col overflow-hidden bg-bg shadow-lg sm:rounded-xl sm:border sm:border-border sm:pt-0 sm:pb-0 ${
          sheet ? "max-h-[85%] rounded-t-xl border-t border-border pb-[max(0.75rem,env(safe-area-inset-bottom))]" : "h-full max-h-full pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
        } ${className}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
