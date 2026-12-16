import type { LucideIcon } from "lucide-react";

export type Segment<T extends string> = { value: T; label: string; icon?: LucideIcon };

export function SegmentedControl<T extends string>({
  value,
  onChange,
  segments,
  className = "",
}: {
  value: T;
  onChange(value: T): void;
  segments: Segment<T>[];
  className?: string;
}) {
  return (
    <div role="radiogroup" className={`flex rounded-lg bg-hover p-[3px] ${className}`}>
      {segments.map(({ value: v, label, icon: Icon }) => (
        <button
          key={v}
          role="radio"
          aria-checked={v === value}
          aria-label={label}
          onClick={() => onChange(v)}
          className={`flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
            v === value ? "bg-elevated text-fg shadow-sm" : "text-muted hover:text-fg"
          }`}
        >
          {Icon && <Icon className="size-3.5" />}
          {label}
        </button>
      ))}
    </div>
  );
}
