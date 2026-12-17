import type { SecretRequestItem } from "@atac/shared";
import { KeyRound, LockKeyhole } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage, SecretInput } from "./components/index.ts";

export type SecretsRequestItem = { requestId: string; reason?: string; secrets: SecretRequestItem[]; provided: string[] | null | undefined };

/** The form an agent's request_secrets call shows in the chat. The values go straight to ATAC, never into a message. */
export function SecretsRequest({ taskId, item }: { taskId: string; item: SecretsRequestItem }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { provided } = item;
  const missing = item.secrets.filter((s) => !s.saved && !values[s.name]);

  async function answer(next: Record<string, string> | null) {
    setBusy(true);
    setError("");
    try {
      await api.answerSecrets(taskId, item.requestId, next);
      setValues({});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void answer(Object.fromEntries(Object.entries(values).filter(([, v]) => v)));
  }

  const pending = provided === undefined;
  const tone = pending ? "text-warning" : "text-subtle";
  return (
    <form onSubmit={submit} className={`space-y-3 rounded-xl border p-4 ${pending ? "border-warning/30 bg-warning/5" : "border-border bg-surface"}`}>
      <div className="flex items-start gap-2.5">
        <KeyRound className={`mt-0.5 size-4 shrink-0 ${tone}`} />
        <div className="min-w-0">
          <p className={`text-xs font-medium ${tone}`}>Secrets for the preview</p>
          <p className="text-sm">{item.reason ?? `The agent asks for ${item.secrets.length === 1 ? "a secret" : `${item.secrets.length} secrets`}.`}</p>
        </div>
      </div>
      {provided === undefined ? (
        <>
          <div className="space-y-3">
            {item.secrets.map((s) => (
              <label key={s.name} className="block space-y-1.5">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <code className="font-mono text-[13px] font-medium">{s.name}</code>
                  {s.saved && <span className="text-xs text-subtle">Saved already</span>}
                </span>
                {s.description && <span className="block text-xs text-muted">{s.description}</span>}
                <SecretInput
                  value={values[s.name] ?? ""}
                  disabled={busy}
                  placeholder={s.saved ? "Leave empty to keep the saved value" : "Paste the value"}
                  onChange={(e) => setValues((v) => ({ ...v, [s.name]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          <p className="flex items-start gap-1.5 text-xs text-subtle">
            <LockKeyhole className="mt-px size-3.5 shrink-0" />
            ATAC keeps these for this project, outside the worktree and the chat, and gives them to its previews as environment variables. The agent sees only
            the names.
          </p>
          <Alert>{error}</Alert>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={busy || missing.length === item.secrets.length}>
              {missing.length && missing.length < item.secrets.length ? `Save, skip ${missing.length}` : "Save"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => answer(null)}>
              Don't add secrets
            </Button>
          </div>
        </>
      ) : (
        <p className="text-xs text-subtle">
          {provided === null
            ? "Declined"
            : provided.length
              ? `Saved ${provided.join(", ")}`
              : item.secrets.some((s) => s.saved)
                ? "Kept the saved values"
                : "Skipped"}
        </p>
      )}
    </form>
  );
}
