import { selectChoices, type AgentConfig, type SessionConfigOption } from "@atac/shared";
import { Check, ChevronDown, Gauge } from "lucide-react";
import { Fragment } from "react";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./Menu.tsx";
import { USAGE_WARNING, UsageMeters, usageShares, type Usage } from "./UsageMeters.tsx";

const shortName = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, "");

function triggerLabel(shown: SessionConfigOption[], current: (o: SessionConfigOption) => unknown) {
  const parts = shown.flatMap((o) => {
    const value = current(o);
    if (o.type === "boolean") return value === true ? [o.name] : [];
    if (value === "default" && o.category !== "mode") return o.category === "model" ? ["Default model"] : [];
    const choice = selectChoices(o).find((c) => c.value === String(value));
    return [shortName(choice?.name ?? String(value))];
  });
  return parts.join(" · ");
}

export function AgentOptionsMenu({
  options,
  value,
  onChange,
  only,
  side = "top",
  usage,
}: {
  options: SessionConfigOption[] | null;
  value: AgentConfig;
  onChange(value: AgentConfig): void;
  only?: string[];
  side?: "top" | "bottom";
  usage?: Usage;
}) {
  const shown = (options ?? []).filter((o) => !only || only.includes(o.category ?? ""));
  if (!shown.length) return null;
  const current = (o: SessionConfigOption) => value[o.id] ?? o.currentValue;
  const label = triggerLabel(shown, current);
  const shares = usageShares(usage);
  const highest = shares.length ? Math.max(...shares) : 0;

  return (
    <Menu
      side={side}
      align="end"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          onClick={toggle}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${shown.map((o) => o.name).join(" and ")}: ${label}`}
          className={`inline-flex h-8 min-w-0 max-w-full items-center gap-1 rounded-md px-2.5 text-[13px] font-medium transition-colors hover:bg-hover hover:text-fg ${open ? "bg-hover text-fg" : "text-muted"}`}
        >
          {highest >= USAGE_WARNING && (
            <span className="flex shrink-0 items-center gap-0.5 text-xs text-warning" title="A usage limit or the context window is nearly full">
              <Gauge className="size-3.5" />
              {Math.round(Math.min(1, highest) * 100)}%
            </span>
          )}
          <span className="truncate">{label || shown[0]!.name}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      )}
    >
      {() => (
        <>
          <div className="max-h-[min(50vh,24rem)] overflow-x-hidden overflow-y-auto">
            {shown.map((o, i) => (
              <Fragment key={o.id}>
                {i > 0 && <MenuSeparator />}
                <MenuLabel>{o.name}</MenuLabel>
                {(o.type === "boolean"
                  ? [
                      { value: "true", name: "On" },
                      { value: "false", name: "Off" },
                    ]
                  : selectChoices(o)
                ).map((c) => {
                  const active = String(current(o)) === c.value;
                  return (
                    <MenuItem key={c.value} active={active} onClick={() => !active && onChange({ ...value, [o.id]: o.type === "boolean" ? c.value === "true" : c.value })}>
                      <span className="flex items-center justify-between gap-3">
                        <span className="truncate">{c.name}</span>
                        {active && <Check className="size-4 shrink-0" />}
                      </span>
                    </MenuItem>
                  );
                })}
              </Fragment>
            ))}
          </div>
          {usage && !!shares.length && (
            <>
              <MenuSeparator />
              <MenuLabel>Usage</MenuLabel>
              <UsageMeters usage={usage} />
            </>
          )}
        </>
      )}
    </Menu>
  );
}
