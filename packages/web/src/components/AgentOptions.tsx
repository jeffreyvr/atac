import { selectChoices, type AgentConfig, type SessionConfigOption } from "@atac/shared";
import { Select } from "./Field.tsx";

export function AgentOptions({
  options,
  value,
  onChange,
  only,
}: {
  options: SessionConfigOption[] | null;
  value: AgentConfig;
  onChange(value: AgentConfig): void;
  only?: string[];
}) {
  const shown = (options ?? []).filter((o) => !only || only.includes(o.category ?? ""));
  return (
    <>
      {shown.map((o) => {
        const current = value[o.id] ?? o.currentValue;
        const choices =
          o.type === "boolean"
            ? [
                { value: "true", label: `${o.name}: on` },
                { value: "false", label: `${o.name}: off` },
              ]
            : selectChoices(o).map((c) => ({ value: c.value, label: c.name }));
        return (
          <Select
            key={o.id}
            aria-label={o.name}
            title={o.description ?? o.name}
            value={String(current)}
            onChange={(e) => onChange({ ...value, [o.id]: o.type === "boolean" ? e.target.value === "true" : e.target.value })}
            options={choices}
          />
        );
      })}
    </>
  );
}

export const COMPOSER_OPTIONS = ["model", "thought_level"];
export const MODE_OPTIONS = ["mode"];
