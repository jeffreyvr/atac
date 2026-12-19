import { CircleAlert, CircleCheck, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export type Tone = "danger" | "warning" | "info" | "success";

export const tones: Record<Tone, { icon: LucideIcon; className: string }> = {
  danger: { icon: CircleAlert, className: "bg-danger/10 text-danger" },
  warning: { icon: TriangleAlert, className: "bg-warning/10 text-warning" },
  info: { icon: Info, className: "bg-hover text-muted" },
  success: { icon: CircleCheck, className: "bg-success/10 text-success" },
};

export function Alert({ tone = "danger", children }: { tone?: Tone; children: ReactNode }) {
  if (!children) return null;
  const { icon: Icon, className } = tones[tone];
  return (
    <div className={`flex items-start gap-2 rounded-lg px-3 py-2.5 text-sm ${className}`}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
