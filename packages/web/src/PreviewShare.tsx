import type { PreviewSharing } from "@atac/shared";
import { Link, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, CopyButton, errorMessage, IconButton, Loader, SegmentedControl, type Segment } from "./components/index.ts";

const DURATIONS: Segment<string>[] = [
  { value: "1", label: "1 hour" },
  { value: "24", label: "1 day" },
  { value: "168", label: "7 days" },
];

const expires = (at: number) => {
  const hours = Math.round((at - Date.now()) / 3_600_000);
  if (hours < 1) return "Expires in less than an hour";
  if (hours < 48) return `Expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  return `Expires ${new Date(at).toLocaleDateString()}`;
};

export function PreviewShare({ taskId, running }: { taskId: string; running: boolean }) {
  const [sharing, setSharing] = useState<PreviewSharing | null>(null);
  const [hours, setHours] = useState("24");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => void api.previewShares(taskId).then(setSharing, (e) => setError(errorMessage(e))), [taskId]);

  async function act(fn: () => Promise<PreviewSharing>) {
    setBusy(true);
    setError("");
    try {
      setSharing(await fn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!sharing) return error ? <Alert>{error}</Alert> : <Loader />;
  if (!sharing.available) return <Alert tone="info">{sharing.reason}</Alert>;

  const environment = Object.entries(sharing.shareEnvironment).map(([k, v]) => `${k}=${v}`).join(", ");
  const restarts = running && !!environment && sharing.links.length === 0;
  const code = (text: string) => <code className="font-mono text-[13px]">{text}</code>;
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted">
        Anyone with a link can open this preview, without an ATAC account, until the link expires or you revoke it. They see only the app, not ATAC.
      </p>
      {sharing.links.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {sharing.links.map((l) => (
            <li key={l.id} className="flex items-center gap-2 py-1.5 pr-1 pl-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[13px]" title={l.url}>
                  {l.url.replace(/^https?:\/\//, "")}
                </p>
                <p className="text-xs text-subtle">{expires(l.expiresAt)}</p>
              </div>
              <CopyButton text={l.url} label="Copy link" />
              <IconButton icon={Trash2} label="Revoke link" size="sm" disabled={busy} onClick={() => act(() => api.revokePreviewShare(taskId, l.id))} />
            </li>
          ))}
        </ul>
      )}
      <Alert tone="warning">
        {environment ? (
          <>
            While a link is active, the preview runs with {code(environment)}, from {code("share.environment")} in the project's x-atac block. Check that it turns off debug pages, which can show environment
            variables and secrets.
          </>
        ) : (
          <>
            Debug pages, such as Laravel's error page, can show the preview's environment variables, including your secrets, to anyone with the link. Turn them off for shared previews with{" "}
            {code("share.environment")} in the project's x-atac block, such as {code('APP_DEBUG: "false"')}.
          </>
        )}
      </Alert>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl value={hours} onChange={setHours} segments={DURATIONS} />
        <Button icon={Link} disabled={busy} onClick={() => act(() => api.sharePreview(taskId, Number(hours)))}>
          Create link
        </Button>
      </div>
      {restarts && <p className="text-xs text-muted">Creating the first link restarts the preview with {code(environment)}.</p>}
      <Alert>{error}</Alert>
    </div>
  );
}
