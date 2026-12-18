import type { PreviewGitHub, ProjectSecret } from "@atac/shared";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage, IconButton, Input, SecretInput, Switch } from "./components/index.ts";

export function PreviewSecrets({ projectId, running }: { projectId: string; running: boolean }) {
  const [secrets, setSecrets] = useState<ProjectSecret[] | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);

  const [github, setGitHub] = useState<PreviewGitHub | null>(null);

  useEffect(() => void api.projectSecrets(projectId).then(setSecrets, (e) => setError(errorMessage(e))), [projectId]);
  useEffect(() => void api.previewGitHub(projectId).then(setGitHub, () => {}), [projectId, secrets]);

  async function shareGitHub(on: boolean) {
    setBusy(true);
    setError("");
    try {
      setGitHub(await api.setPreviewGitHub(projectId, on));
      setChanged(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<ProjectSecret[]>) {
    setBusy(true);
    setError("");
    try {
      setSecrets(await fn());
      setChanged(true);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await act(() => api.setProjectSecret(projectId, name.trim(), value))) setName(""), setValue("");
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        Secrets are kept for this project, outside its worktrees, and every preview gets them as environment variables, also for{" "}
        <code className="font-mono">{"${NAME}"}</code> in the Compose file. Agents see only the names.
      </p>
      {secrets && secrets.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {secrets.map((s) => (
            <li key={s.name} className="flex items-center gap-2 py-1 pr-1 pl-3">
              <code className="min-w-0 flex-1 truncate font-mono text-[13px]">{s.name}</code>
              <span className="shrink-0 text-xs text-subtle">{new Date(s.updatedAt).toLocaleDateString()}</span>
              <IconButton icon={Trash2} label={`Remove ${s.name}`} size="sm" disabled={busy} onClick={() => act(() => api.removeProjectSecret(projectId, s.name))} />
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="flex flex-wrap gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="NAME"
          aria-label="Secret name"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-32 flex-1 font-mono sm:max-w-56"
        />
        <SecretInput value={value} onChange={(e) => setValue(e.target.value)} placeholder="Value" aria-label="Secret value" className="min-w-40 flex-[2]" />
        <Button type="submit" variant="outline" icon={Plus} disabled={busy || !name.trim() || !value}>
          {secrets?.some((s) => s.name === name.trim()) ? "Replace" : "Add"}
        </Button>
      </form>
      {github && (
        <div className="flex items-start gap-3 rounded-md border border-border p-3">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm">Give previews my GitHub token as GH_TOKEN</p>
            <p className="text-xs text-muted">
              {github.overriddenBySecret
                ? "Previews use this project's own GH_TOKEN secret instead."
                : !github.login
                  ? "For private Composer or npm packages on GitHub. Connect GitHub in Settings to use it."
                  : `For private Composer or npm packages on GitHub. Code in this project's previews, including its dependencies, can then act on GitHub as ${github.login}.`}
            </p>
          </div>
          <Switch checked={github.on} disabled={busy || (!github.login && !github.on)} onChange={shareGitHub} label="Give previews my GitHub token as GH_TOKEN" />
        </div>
      )}
      {changed && running && <Alert tone="info">Stop and start the preview to use the changed secrets.</Alert>}
      <Alert>{error}</Alert>
    </div>
  );
}
