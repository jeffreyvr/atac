import type { Preview, Task } from "@atac/shared";
import { ArrowLeft, ArrowRight, Container, ExternalLink, FlaskConical, KeyRound, Play, Share2, RotateCw, ScrollText, Sparkles, Square, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, Dialog, errorMessage, IconButton, Loader } from "./components/index.ts";
import { PreviewSecrets } from "./PreviewSecrets.tsx";
import { PreviewShare } from "./PreviewShare.tsx";
import { navigate } from "./router.ts";

export function PreviewPanel({ task, active, onTaskCreated }: { task: Task; active: boolean; onTaskCreated(): Promise<void> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [homeLoads, setHomeLoads] = useState(0);
  const [reportedNav, setReportedNav] = useState<FrameNav | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const closed = task.status === "merged" || task.status === "discarded";

  const refresh = useCallback(() => api.preview(task.id).then(setPreview, (e) => setError(errorMessage(e))), [task.id]);
  const closePortalDialogs = () => {
    setLogs(null);
    setSecretsOpen(false);
    setShareOpen(false);
  };
  useEffect(() => {
    if (active) void refresh();
    else closePortalDialogs();
  }, [active, refresh]);

  useEffect(() => {
    setReportedNav(null);
    const onMessage = (e: MessageEvent) => {
      if (e.source && e.source === frameRef.current?.contentWindow && e.data?.atacPreview === "location")
        setReportedNav({ href: String(e.data.href), canGoBack: !!e.data.canGoBack, canGoForward: !!e.data.canGoForward });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [homeLoads, preview?.status]);

  const tell = (cmd: "back" | "forward" | "reload") => frameRef.current?.contentWindow?.postMessage({ atacPreview: cmd }, "*");
  const reload = () => (reportedNav ? tell("reload") : setHomeLoads((f) => f + 1));

  const starting = preview?.status === "starting";
  const testing = !!preview?.tests?.running;
  const logsOpen = logs !== null;

  useEffect(() => {
    if (!starting && !testing && !logsOpen) return;
    const t = setInterval(() => {
      if (starting || testing) void refresh();
      if (logsOpen) api.previewLogs(task.id).then(setLogs, () => {});
    }, 1500);
    return () => clearInterval(t);
  }, [starting, testing, logsOpen, refresh, task.id]);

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

  const openLogs = () => api.previewLogs(task.id).then(setLogs, (e) => setError(errorMessage(e)));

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
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted" title={`Preview ${label.toLowerCase()}`}>
          <span className={`size-1.5 rounded-full ${dot}`} />
          <span className={url ? "max-sm:sr-only" : ""}>{label}</span>
        </span>
        {status === "running" && (
          <div className="flex shrink-0 items-center">
            <IconButton icon={ArrowLeft} label="Back" size="sm" disabled={!reportedNav?.canGoBack} onClick={() => tell("back")} />
            <IconButton icon={ArrowRight} label="Forward" size="sm" disabled={!reportedNav?.canGoForward} onClick={() => tell("forward")} />
            <IconButton icon={RotateCw} label="Reload" size="sm" onClick={reload} />
          </div>
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-subtle" title={reportedNav?.href ?? url ?? undefined}>
          {(reportedNav?.href ?? url)?.replace(/^https?:\/\//, "")}
        </span>
        {status !== "unavailable" && !closed && <IconButton icon={Share2} label="Share" size="sm" onClick={() => setShareOpen(true)} />}
        {preview.tests && (
          <IconButton
            icon={preview.tests.running ? Loader : FlaskConical}
            label={preview.tests.running ? "The tests are running; the result shows in the chat" : "Run the tests; the result shows in the chat"}
            size="sm"
            disabled={busy || preview.tests.running || (!preview.tests.isolated && status !== "running")}
            onClick={() => act(() => api.runTests(task.id))}
          />
        )}
        <IconButton icon={KeyRound} label="Secrets" size="sm" onClick={() => setSecretsOpen(true)} />
        {status !== "unavailable" && (
          <IconButton icon={ScrollText} label="Logs" size="sm" onClick={openLogs} />
        )}
        {status === "running" && (
          <>
            <IconButton icon={Square} label="Stop" size="sm" disabled={busy} onClick={() => act(() => api.stopPreview(task.id))} />
            <IconButton icon={ExternalLink} label="Open in new tab" size="sm" onClick={() => window.open(api.previewOpenUrl(task.id), "_blank", "noopener")} />
          </>
        )}
        {starting && (
          <Button variant="ghost" size="sm" icon={Loader} disabled>
            Starting
          </Button>
        )}
        {(status === "stopped" || status === "error") && (
          <Button variant="secondary" size="sm" icon={Play} disabled={busy} onClick={() => act(() => api.startPreview(task.id))}>
            {status === "error" ? "Retry" : "Start"}
          </Button>
        )}
      </div>
      {status === "running" ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <iframe key={homeLoads} ref={frameRef} title="Preview" src={api.previewOpenUrl(task.id)} className="min-h-0 w-full flex-1 bg-white" />
          {error && (
            <div className="absolute inset-x-3 top-3 flex items-start gap-1 rounded-lg bg-bg shadow-lg">
              <div className="min-w-0 flex-1">
                <Alert>{error}</Alert>
              </div>
              <IconButton icon={X} label="Dismiss" size="sm" className="mt-1 mr-1" onClick={() => setError("")} />
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center text-sm text-subtle">
          <Container className="size-6" />
          {starting ? "Starting the preview…" : status === "unavailable" ? "Previews aren't available on this server." : "The preview isn't running."}
          {(preview.error || error) && (
            <div className="w-full max-w-xl space-y-2 text-left">
              {preview.error && <Alert tone={status === "unavailable" ? "warning" : "danger"}>{preview.error}</Alert>}
              <Alert>{error}</Alert>
            </div>
          )}
          {status === "error" && (
            <Button variant="ghost" size="sm" icon={ScrollText} onClick={openLogs}>
              Show the logs
            </Button>
          )}
        </div>
      )}
      {secretsOpen && (
        <Dialog label="Preview secrets" onClose={() => setSecretsOpen(false)} className="sm:h-auto sm:max-h-[min(640px,calc(100vh-3rem))] sm:max-w-xl">
          <header className="flex h-14 shrink-0 items-center border-b border-border px-5">
            <h2 className="mr-auto text-sm font-semibold">Secrets</h2>
            <IconButton icon={X} label="Close" size="sm" onClick={() => setSecretsOpen(false)} className="-mr-2" />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <PreviewSecrets projectId={task.projectId} running={status === "running"} />
          </div>
        </Dialog>
      )}
      {shareOpen && (
        <Dialog label="Share the preview" onClose={() => setShareOpen(false)} className="sm:h-auto sm:max-h-[min(640px,calc(100vh-3rem))] sm:max-w-xl">
          <header className="flex h-14 shrink-0 items-center border-b border-border px-5">
            <h2 className="mr-auto text-sm font-semibold">Share the preview</h2>
            <IconButton icon={X} label="Close" size="sm" onClick={() => setShareOpen(false)} className="-mr-2" />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <PreviewShare taskId={task.id} running={status === "running"} />
          </div>
        </Dialog>
      )}
      {logsOpen && (
        <Dialog label="Preview logs" onClose={() => setLogs(null)} className="sm:h-[min(720px,calc(100vh-3rem))] sm:max-w-4xl">
          <header className="flex h-14 shrink-0 items-center border-b border-border px-5">
            <h2 className="mr-auto text-sm font-semibold">Logs</h2>
            <IconButton icon={X} label="Close" size="sm" onClick={() => setLogs(null)} className="-mr-2" />
          </header>
          <LogOutput text={logs} />
        </Dialog>
      )}
    </div>
  );
}

type FrameNav = { href: string; canGoBack: boolean; canGoForward: boolean };

function LogOutput({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    if (pinned.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={ref}
      onScroll={(e) => (pinned.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}
      className="min-h-0 flex-1 overflow-auto bg-surface px-5 py-4 font-mono text-xs leading-5 whitespace-pre-wrap text-muted"
    >
      {text || "No output yet."}
    </pre>
  );
}
