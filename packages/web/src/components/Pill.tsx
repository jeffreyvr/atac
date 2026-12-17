import { type LucideIcon } from "lucide-react";
import { Loader } from "./Loader.tsx";
import type { ReactNode } from "react";

export function Pill({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className="pointer-events-none flex items-center gap-1.5 rounded-full border border-border bg-elevated px-2.5 py-1 text-xs text-muted shadow-sm">
      {Icon ? <Icon className="size-3.5" /> : <Loader className="size-3.5" />}
      {children}
    </div>
  );
}
