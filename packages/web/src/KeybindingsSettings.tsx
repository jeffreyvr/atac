import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./components/index.ts";
import { actions, comboOf, formatCombo, isMac, resetBindings, setBinding, useBindings, type Action } from "./keybindings.ts";
import { Row } from "./Settings.tsx";

export function KeybindingsSettings() {
  const keys = useBindings();
  const [recording, setRecording] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const changed = actions.some((a) => keys[a.id] !== a.default);

  // Capturing on the window runs before the app's shortcuts and needs no focus, which Safari does not give buttons on click.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      record(recording, e);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  function record(action: Action, e: KeyboardEvent) {
    if (e.key === "Escape") return setRecording(null);
    const combo = comboOf(e);
    if (!combo) return setError(e.key === "Meta" || e.key === "Control" || e.key === "Alt" || e.key === "Shift" ? "" : `Hold ${isMac ? "⌘" : "Ctrl"} with the key.`);
    const taken = actions.find((a) => a.id !== action && keys[a.id] === combo);
    if (taken) return setError(`${formatCombo(combo)} is already used for ${taken.label}.`);
    setBinding(action, combo);
    setRecording(null);
    setError("");
  }

  return (
    <div className="space-y-6">
      <div className="divide-y divide-border">
        {actions.map((a) => (
          <Row key={a.id} title={a.label} description={recording === a.id && error ? error : a.description}>
            <button
              onClick={() => {
                setError("");
                setRecording(recording === a.id ? null : a.id);
              }}
              className={`flex h-8 min-w-24 items-center justify-center rounded-md border px-3 text-sm shadow-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-accent/25 ${
                recording === a.id ? "border-border-strong text-muted" : "border-border text-fg hover:bg-hover"
              }`}
            >
              {recording === a.id ? "Press keys…" : <kbd className="font-sans">{formatCombo(keys[a.id])}</kbd>}
            </button>
          </Row>
        ))}
      </div>
      {changed && (
        <Button variant="ghost" size="sm" icon={RotateCcw} onClick={resetBindings}>
          Restore defaults
        </Button>
      )}
    </div>
  );
}
