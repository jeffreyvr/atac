import type { AgentQuota, QuotaMeter } from "@atac/shared";

export type Usage = { context?: { used: number; size: number } | null; quota?: AgentQuota | null };

export const USAGE_WARNING = 0.8;

const tokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function resetTime(at: number) {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return at - Date.now() < 20 * 3600_000 ? time : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

const resetsAt = (m: QuotaMeter) => (m.resetsAt ? Date.parse(m.resetsAt) : NaN);
const lapsed = (m: QuotaMeter) => resetsAt(m) <= Date.now();
const share = (m: QuotaMeter) => (typeof m.usedPercent === "number" ? m.usedPercent / 100 : typeof m.used === "number" && m.limit ? m.used / m.limit : null);

function amount(n: number, unit: string | null | undefined) {
  if (unit && /^[A-Z]{3}$/.test(unit)) return new Intl.NumberFormat([], { style: "currency", currency: unit }).format(n);
  return unit ? `${n} ${unit}` : String(n);
}

function meterDetail(m: QuotaMeter) {
  if (lapsed(m)) return "Reset since the last turn";
  const parts: string[] = [];
  if (typeof m.used === "number" && typeof m.limit === "number") parts.push(`${amount(m.used, m.unit)} of ${amount(m.limit, m.unit)}`);
  else if (typeof m.remaining === "number") parts.push(`${amount(m.remaining, m.unit)} left`);
  if (Number.isFinite(resetsAt(m))) parts.push(`resets ${resetTime(resetsAt(m))}`);
  return parts.join(" · ");
}

export function usageShares(usage: Usage | undefined): number[] {
  const context = usage?.context?.size ? [usage.context.used / usage.context.size] : [];
  const meters = (usage?.quota?.pools ?? []).flatMap((p) => p.meters).filter((m) => !lapsed(m));
  const warned = meters.flatMap((m) => (m.status === "exceeded" ? [1] : m.status === "warning" ? [USAGE_WARNING] : []));
  return [...context, ...meters.flatMap((m) => share(m) ?? []), ...warned];
}

function Meter({ label, value, detail, status }: { label: string; value: number | null; detail: string; status?: string | null }) {
  const pct = value === null ? null : Math.round(Math.min(1, value) * 100);
  const high = status === "exceeded" || (value ?? 0) >= 0.95 ? "bg-danger" : status === "warning" || (value ?? 0) >= USAGE_WARNING ? "bg-warning" : "bg-muted";
  return (
    <div className="space-y-1 px-2 py-1.5">
      <div className="flex items-baseline justify-between gap-4 text-[13px] whitespace-nowrap">
        <span>{label}</span>
        <span className="text-xs text-subtle tabular-nums">{[pct === null ? null : `${pct}%`, detail].filter(Boolean).join(" · ")}</span>
      </div>
      {pct !== null && (
        <div className="h-1 overflow-hidden rounded-full bg-hover">
          <div className={`h-full rounded-full ${high}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

export function UsageMeters({ usage }: { usage: Usage }) {
  const { context, quota } = usage;
  const pools = (quota?.pools ?? []).filter((p) => p.meters.length);
  return (
    <div className="w-72 max-w-full space-y-0.5 pb-1">
      {context && context.size > 0 && <Meter label="Context" value={context.used / context.size} detail={`${tokens(context.used)} of ${tokens(context.size)}`} />}
      {pools.map((pool) => (
        <div key={pool.poolId}>
          {pools.length > 1 && <p className="px-2 pt-1.5 text-xs text-subtle">{pool.label ?? pool.poolId}</p>}
          {pool.meters.map((m) => (
            <Meter key={m.meterId} label={m.label ?? m.meterId} value={lapsed(m) ? null : share(m)} detail={meterDetail(m)} status={lapsed(m) ? null : m.status} />
          ))}
        </div>
      ))}
    </div>
  );
}
