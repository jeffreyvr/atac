import type { DictationEngine, DictationState } from "@atac/shared";
import { ArrowLeft, Check, Download, KeyRound, LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { dictation } from "./api.ts";
import { Alert, Button, errorMessage, formatSize, IconButton, Input, SegmentedControl, Select } from "./components/index.ts";
import { navigate } from "./router.ts";

const ENGINES: { value: DictationEngine; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "local", label: "Local Whisper" },
  { value: "groq", label: "Groq" },
  { value: "openai", label: "OpenAI" },
  { value: "custom", label: "Custom" },
];

const LANGUAGES = [
  { value: "auto", label: "Detect automatically" },
  { value: "en", label: "English" },
  { value: "nl", label: "Dutch" },
  { value: "de", label: "German" },
  { value: "fr", label: "French" },
  { value: "es", label: "Spanish" },
  { value: "it", label: "Italian" },
  { value: "pt", label: "Portuguese" },
];

const ACTIVE: Record<string, string> = { local: "local Whisper", groq: "Groq", openai: "OpenAI", custom: "your custom provider" };

export function DictationSettings() {
  const [state, setState] = useState<DictationState | null>(null);
  const [error, setError] = useState("");

  async function act(fn: () => Promise<DictationState>) {
    setError("");
    try {
      setState(await fn());
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  useEffect(() => void act(dictation.state), []);
  const busy = !!state && (state.runtime === "installing" || state.models.some((m) => m.progress !== null));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void dictation.state().then(setState), 700);
    return () => clearInterval(t);
  }, [busy]);

  if (!state) return <div className="text-sm text-muted">{error || "Loading…"}</div>;
  const showLocal = state.engine === "auto" || state.engine === "local";
  const cloud = state.engine === "groq" || state.engine === "openai" || state.engine === "custom" ? state.engine : null;

  return (
    <div className="space-y-8">
      <section>
        <Alert tone={state.active ? "success" : "info"}>
          {state.active ? `Dictation uses ${ACTIVE[state.active]}.` : "Not set up yet. Download a speech model below, or pick a provider with an API key."}
        </Alert>
      </section>

      <section className="space-y-3">
        <h2 className="px-1 text-xs font-medium text-subtle">Engine</h2>
        <div className="overflow-x-auto [scrollbar-width:none]">
          <SegmentedControl value={state.engine} onChange={(engine) => act(() => dictation.update({ engine }))} segments={ENGINES} className="min-w-max" />
        </div>
        {state.engine === "auto" && <p className="px-1 text-sm text-muted">Uses Groq or OpenAI when this server has their key, otherwise Whisper on this machine.</p>}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
          <span className="text-sm">Language</span>
          <Select value={state.language} options={LANGUAGES} onChange={(e) => act(() => dictation.update({ language: e.target.value }))} />
        </div>
      </section>

      {showLocal && (
        <section className="space-y-3">
          <h2 className="px-1 text-xs font-medium text-subtle">Speech models on this server</h2>
          <p className="px-1 text-sm text-muted">Whisper runs on the ATAC machine: free, private, and no key needed.</p>
          <div className="divide-y divide-border rounded-xl border border-border">
            {state.models.map((m) => {
              const inUse = m.installed && m.id === state.model;
              return (
                <div key={m.id} className="flex items-center gap-3 p-3">
                  <button
                    type="button"
                    disabled={!m.installed}
                    onClick={() => act(() => dictation.update({ model: m.id }))}
                    aria-pressed={inUse}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
                  >
                    <span
                      className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${inUse ? "border-accent bg-accent text-accent-fg" : "border-border-strong"}`}
                    >
                      {inUse && <Check className="size-3" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">
                        {m.name} <span className="font-normal text-subtle">· {formatSize(m.size)}</span>
                      </span>
                      <span className="block text-xs text-muted">{m.note}</span>
                      {m.progress !== null && (
                        <span className="mt-1.5 block h-1 w-40 overflow-hidden rounded-full bg-hover">
                          <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round(m.progress * 100)}%` }} />
                        </span>
                      )}
                    </span>
                  </button>
                  {m.progress !== null ? (
                    <span className="flex items-center gap-1.5 text-xs text-muted tabular-nums">
                      <LoaderCircle className="size-3.5 animate-spin" />
                      {state.runtime === "installing" ? "Installing Whisper" : `${Math.round(m.progress * 100)}%`}
                    </span>
                  ) : m.installed ? (
                    <IconButton icon={Trash2} label={`Delete ${m.name}`} size="sm" variant="danger" onClick={() => act(() => dictation.remove(m.id))} />
                  ) : (
                    <Button size="sm" variant="outline" icon={Download} disabled={busy} onClick={() => act(() => dictation.install(m.id))}>
                      Download
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          <Alert>{state.error}</Alert>
        </section>
      )}

      {cloud && <CloudSettings key={cloud} provider={cloud} state={state} onSave={(patch) => act(() => dictation.update(patch))} />}
      <Alert>{error}</Alert>
    </div>
  );
}

function CloudSettings({
  provider,
  state,
  onSave,
}: {
  provider: "groq" | "openai" | "custom";
  state: DictationState;
  onSave(patch: Record<string, unknown>): Promise<void>;
}) {
  const [key, setKey] = useState("");
  const [url, setUrl] = useState(state.custom.url);
  const [model, setModel] = useState(state.custom.model);
  const source = state.keys[provider];
  const env = provider === "groq" ? "GROQ_API_KEY" : "OPENAI_API_KEY";
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        await onSave({ ...(key ? { keys: { [provider]: key } } : {}), ...(provider === "custom" ? { custom: { url, model } } : {}) });
        setKey("");
      }}
    >
      <h2 className="px-1 text-xs font-medium text-subtle">{provider === "custom" ? "Custom provider" : "API key"}</h2>
      {provider === "custom" && (
        <>
          <p className="px-1 text-sm text-muted">Any service with an OpenAI-style transcription API, such as a Whisper server you run.</p>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://whisper.example.com/v1" aria-label="Base URL" />
          <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="whisper-1" aria-label="Model" />
        </>
      )}
      <Input
        type="password"
        autoComplete="off"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        placeholder={
          source === "saved"
            ? "Saved. Enter a new key to replace it"
            : source === "env"
              ? `Using ${env} from the server`
              : provider === "custom"
                ? "API key, if it needs one"
                : "API key"
        }
        aria-label="API key"
      />
      <div className="flex justify-end gap-2">
        {source === "saved" && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onSave({ keys: { [provider]: "" } })}>
            Remove saved key
          </Button>
        )}
        <Button size="sm" variant="primary" icon={KeyRound}>
          Save
        </Button>
      </div>
    </form>
  );
}
