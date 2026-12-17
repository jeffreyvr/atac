/** The Peak from brand/logo.svg: the wordmark's A without its crossbar. */
const PEAK = "M0,61.46 L35.12,1.25 H45.15 L80.27,61.46 H71.49 L40.135,7.70 L8.78,61.46 Z";

export function Logo({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 1.25 80.27 60.21" fill="currentColor" className={className} aria-hidden>
      <path d={PEAK} />
    </svg>
  );
}
