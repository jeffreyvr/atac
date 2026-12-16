import { selectChoices, type AgentConfig, type SessionConfigOption } from "@atac/shared";
import { Check, ChevronDown } from "lucide-react";
import { Fragment } from "react";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./Menu.tsx";

export function AgentOptionsMenu({
  options,
  value,
  onChange,
  only,
  side = "top",
}: {
  options: SessionConfigOption[] | null;
  value: AgentConfig;
  onChange(value: AgentConfig): void;
  only?: string[];
  side?: "top" | "bottom";
}) {
  const shown = (options ?? []).filter((o) => !only || only.includes(o.category ?? ""));
  if (!shown.length) return null;
  const current = (o: SessionConfigOption) => value[o.id] ?? o.currentValue;
  const label = shown
    .map((o) => (o.type === "boolean" ? (current(o) === true ? o.name : null) : (selectChoices(o).find((c) => c.value === String(current(o)))?.name ?? String(current(o)))))
    .filter(Boolean)
    .join(" · ");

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
          <span className="truncate">{label || shown[0]!.name}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      )}
    >
      {() => (
        <div className="max-h-[min(60vh,28rem)] overflow-y-auto">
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
      )}
    </Menu>
  );
}
