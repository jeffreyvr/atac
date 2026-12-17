import type { Preview, Task } from "@atac/shared";
import { Container, ExternalLink, KeyRound, LoaderCircle, Play, RotateCw, ScrollText, Sparkles, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage, IconButton } from "./components/index.ts";
import { PreviewSecrets } from "./PreviewSecrets.tsx";
import { navigate } from "./router.ts";

export function PreviewPanel({ task, onTaskCreated }: { task: Task; onTaskCreated(): Promise<void> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [secretsOpen, setSecretsOpen] = useState(false);
  // Bumping it reloads the frame; the frame's own location is on another origin, so it can't be read.
  const [frame, setFrame] = useState(0);
  const closed = task.status === "merged" || task.status === "discarded";

  const refresh = useCallback(() => api.preview(task.id).then(setPreview, (e) => setError(errorMessage(e))), [task.id]);
  useEffect(() => void refresh(), [refresh]);

  const starting = preview?.status === "starting";
  const logsOpen = logs !== null;

  useEffect(() => {
    if (!starting && !logsOpen) return;
    const t = setInterval(() => {
      if (starting) void refresh();
      if (logsOpen) api.previewLogs(task.id).then(setLogs, () => {});
    }, 1500);
    return () => clearInterval(t);
  }, [starting, logsOpen, refresh, task.id]);

  async function act(fn: () => Promise<Preview>) {
    setBusy(true);
    setError("");
    try {
      setPreview(await fn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const toggleLogs = () => (logsOpen ? setLogs(null) : api.previewLogs(task.id).then(setLogs, (e) => setError(errorMessage(e))));

  async function setUp() {
    setBusy(true);
    setError("");
    try {
      const created = await api.setupPreview(task.projectId, task.agentId);
      await onTaskCreated();
      navigate(`/t/${created.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  if (closed) return <p className="p-6 text-center text-sm text-subtle">This task was {task.status}, so its preview is gone.</p>;

  if (!preview || preview.status === "unconfigured")
    return preview ? (
      <div className="mx-auto w-full max-w-4xl p-3 sm:p-6">
        <div className="space-y-3 rounded-xl border border-dashed border-border px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex min-w-48 flex-1 items-start gap-3 text-sm text-muted">
              <Container className="mt-0.5 size-4 shrink-0 text-subtle" />
              <p>
                No preview yet. An agent can write the project's Compose config, and ATAC checks it until the app runs. Or add an{" "}
                <code className="rounded-md bg-hover px-1.5 py-0.5 font-mono text-[13px] text-fg">x-atac.preview</code> block yourself.
              </p>
            </div>
            <Button variant="outline" size="sm" icon={Sparkles} disabled={busy} className="ml-auto" onClick={setUp}>
              Set up with an agent
            </Button>
          </div>
          <Alert>{error}</Alert>
        </div>
      </div>
    ) : null;

  const { status, url } = preview;
  const label = { unavailable: "Unavailable", stopped: "Stopped", starting: "Starting", running: "Running", error: "Failed" }[status];
  const dot = { unavailable: "bg-subtle", stopped: "bg-subtle", starting: "bg-muted animate-pulse", running: "bg-success", error: "bg-danger" }[status];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4">
      <section className="shrink-0 space-y-3 rounded-xl border border-border bg-surface p-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-48 flex-1 items-center gap-2.5 pl-1">
            <Container className="size-4 shrink-0 text-subtle" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium">
                Preview
                <span className="flex items-center gap-1.5 text-xs font-normal text-muted">
                  <span className={`size-1.5 rounded-full ${dot}`} />
                  {label}
                </span>
              </div>
              {url && <div className="truncate text-xs text-subtle">{url}</div>}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="sm" icon={KeyRound} aria-expanded={secretsOpen} onClick={() => setSecretsOpen((o) => !o)}>
              Secrets
            </Button>
            {status !== "unavailable" && (
              <Button variant="ghost" size="sm" icon={ScrollText} onClick={toggleLogs}>
                {logsOpen ? "Hide logs" : "Logs"}
              </Button>
            )}
            {status === "running" && (
              <>
                <Button variant="ghost" size="sm" icon={Square} disabled={busy} onClick={() => act(() => api.stopPreview(task.id))}>
                  Stop
                </Button>
                <IconButton icon={RotateCw} label="Reload" size="sm" onClick={() => setFrame((f) => f + 1)} />
                <Button variant="primary" size="sm" icon={ExternalLink} onClick={() => window.open(api.previewOpenUrl(task.id), "_blank", "noopener")}>
                  Open in new tab
                </Button>
              </>
            )}
            {starting && (
              <Button variant="secondary" size="sm" icon={LoaderCircle} disabled className="[&>svg]:animate-spin">
                Starting
              </Button>
            )}
            {(status === "stopped" || status === "error") && (
              <Button variant="primary" size="sm" icon={Play} disabled={busy} onClick={() => act(() => api.startPreview(task.id))}>
                {status === "error" ? "Retry" : "Start preview"}
              </Button>
            )}
          </div>
        </div>
        {preview.error && <Alert tone={status === "unavailable" ? "warning" : "danger"}>{preview.error}</Alert>}
        <Alert>{error}</Alert>
        {secretsOpen && <PreviewSecrets projectId={task.projectId} running={status === "running"} />}
        {logsOpen && (
          <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-bg px-3 py-2.5 font-mono text-xs leading-5 whitespace-pre-wrap text-muted">
            {logs || "No output yet."}
          </pre>
        )}
      </section>
      {status === "running" && (
        <iframe key={frame} title="Preview" src={api.previewOpenUrl(task.id)} className="min-h-0 w-full flex-1 rounded-xl border border-border bg-white" />
      )}
    </div>
  );
}
