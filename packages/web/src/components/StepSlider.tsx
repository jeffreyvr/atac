import type { ReactNode } from "react";

export function StepSlider({
  value,
  steps,
  onChange,
  label,
  start,
  end,
  className = "",
}: {
  value: number;
  steps: number;
  onChange(value: number): void;
  label: string;
  start?: ReactNode;
  end?: ReactNode;
  className?: string;
}) {
  const at = (i: number) => `${(i / (steps - 1)) * 100}%`;
  return (
    <div className={className}>
      <div className="relative mx-2.5 h-5">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-hover" />
        <div className="absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-full bg-fg" style={{ width: at(value) }} />
        {Array.from({ length: steps }, (_, i) => (
          <span
            key={i}
            className={`absolute top-1/2 size-1 -translate-1/2 rounded-full ${i < value ? "bg-bg/60" : "bg-subtle"}`}
            style={{ left: at(i) }}
          />
        ))}
        <input
          type="range"
          min={0}
          max={steps - 1}
          step={1}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label={label}
          className="peer absolute -inset-x-2.5 inset-y-0 z-10 cursor-pointer opacity-0"
        />
        <span
          className="pointer-events-none absolute top-1/2 size-5 -translate-1/2 rounded-full border border-border-strong bg-elevated shadow-sm transition-[left] peer-focus-visible:ring-[3px] peer-focus-visible:ring-accent/25"
          style={{ left: at(value) }}
        />
      </div>
      {(start || end) && (
        <div className="mt-1.5 flex items-end justify-between text-muted">
          <span>{start}</span>
          <span>{end}</span>
        </div>
      )}
    </div>
  );
}
