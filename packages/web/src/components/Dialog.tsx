import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function Dialog({ label, onClose, children, className = "" }: { label: string; onClose(): void; children: ReactNode; className?: string }) {
  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [onClose, previous]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`flex h-full max-h-full w-full flex-col overflow-hidden bg-bg shadow-lg sm:rounded-xl sm:border sm:border-border ${className}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
