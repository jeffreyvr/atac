export function Loader({ className = "size-4", strokeWidth = 2, label }: { className?: string; strokeWidth?: number; label?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path d={PEAK} opacity={0.3} />
      <path d={PEAK} pathLength={1} className="peak-loader-run" />
    </svg>
  );
}

const PEAK = "M2.5,19.5 L10.8,5 H13.2 L21.5,19.5";
