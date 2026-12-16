import { Upload, type LucideIcon } from "lucide-react";

export function DropOverlay({ show, icon: Icon = Upload, children }: { show: boolean; icon?: LucideIcon; children: string }) {
  if (!show) return null;
  return (
    <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-xl border border-dashed border-border-strong bg-bg/80 backdrop-blur-[2px]">
      <div className="flex items-center gap-2 rounded-full border border-border bg-elevated px-3.5 py-2 text-sm text-muted shadow-sm">
        <Icon className="size-4" strokeWidth={2} />
        {children}
      </div>
    </div>
  );
}
