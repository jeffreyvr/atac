import type { UpdateChannel } from "@atac/shared";
import { Bug, Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Alert, Button, errorMessage, Markdown, SegmentedControl } from "./components/index.ts";
import { reportIssueUrl } from "./crash.ts";
import { Row } from "./Settings.tsx";
import { updateAction, useUpdate } from "./updates.ts";

const ago = (ms: number) => {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

export function AboutSettings() {
  const u = useUpdate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!u) return null;

  const act = async (action: Parameters<typeof updateAction>[0]) => {
    setBusy(true);
    setError("");
    try {
      await updateAction(action);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const running = u.status === "updating" || u.status === "restarting";
  const version = u.channel === "main" && u.commit ? `${u.version} (${u.commit.slice(0, 7)})` : u.version;

  return (
    <div className="space-y-6">
      <div className="divide-y divide-border">
        <Row title="Version" description={u.checkedAt ? `Checked ${ago(u.checkedAt)}${u.checkError ? `, but ${u.checkError}` : ""}.` : "Not checked yet."}>
          <div className="flex items-center gap-2">
            <span className="text-sm">{version}</span>
            <Button size="sm" variant="ghost" icon={RefreshCw} disabled={busy || running} onClick={() => act("check")}>
              Check
            </Button>
          </div>
        </Row>
        {u.install !== "desktop" && (
          <Row title="Channel" description="Stable gets tested releases. Main gets every change as soon as it's pushed." stackOnPhone>
            <SegmentedControl<UpdateChannel>
              value={u.channel}
              onChange={(c) => void act(c)}
              segments={[
                { value: "stable", label: "Stable" },
                { value: "main", label: "Main" },
              ]}
              className="w-full sm:w-48"
            />
          </Row>
        )}
        <Row title="Report an issue" description="Found a bug or a crash? Open an issue on GitHub. ATAC fills in its version and your browser.">
          <Button size="sm" variant="ghost" icon={Bug} onClick={() => window.open(reportIssueUrl(), "_blank", "noopener")}>
            Report
          </Button>
        </Row>
      </div>

      {u.last?.result === "rolled-back" && (
        <Alert tone="warning">
          Version {u.last.to} didn't start, so ATAC went back to {u.last.from} and the data you had before the update.
        </Alert>
      )}

      {u.available && u.latest ? (
        <div className="space-y-4 rounded-xl border border-border p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="mr-auto min-w-0">
              <div className="text-sm font-medium">{u.channel === "main" ? "New changes on main" : `ATAC ${u.latest.version} is out`}</div>
              <a href={u.latest.url} target="_blank" rel="noopener" className="text-sm text-muted hover:text-fg hover:underline">
                See it on GitHub
              </a>
            </div>
            {u.install === "desktop" && (
              <Button size="sm" variant="primary" icon={Download} onClick={() => window.open(u.latest!.download ?? u.latest!.url, "_blank", "noopener")}>
                Download
              </Button>
            )}
            {u.install === "service" &&
              (u.status === "waiting" ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => act("cancel")}>
                  Cancel
                </Button>
              ) : (
                <Button size="sm" variant="primary" icon={Download} disabled={busy || running} onClick={() => act("start")}>
                  {running ? (u.step ?? "Updating") + "…" : "Update now"}
                </Button>
              ))}
          </div>
          {u.status === "waiting" && <p className="text-sm text-muted">Agents are working. ATAC updates as soon as they finish, so no turn gets cut off.</p>}
          {u.status === "restarting" && <p className="text-sm text-muted">ATAC is restarting. This page reloads when it's back.</p>}
          {u.install === "desktop" && (
            <p className="text-sm text-muted">
              The app updates itself: it asks to relaunch once the update is downloaded, or choose ATAC › Check for Updates… in the menu bar. You can also open the download and drag ATAC to Applications. Your projects and tasks stay.
            </p>
          )}
          {u.install === "checkout" && (
            <p className="text-sm text-muted">
              This ATAC runs from a checkout you manage, so update it yourself with <code className="font-mono text-xs">git pull && bun run build</code> and a restart.
            </p>
          )}
          {u.latest.notes.trim() && (
            <div className="max-h-72 overflow-y-auto border-t border-border pt-4 text-sm">
              <Markdown>{u.latest.notes}</Markdown>
            </div>
          )}
        </div>
      ) : (
        u.checkedAt &&
        !u.checkError && (
          <p className="text-sm text-muted">{u.latest || u.channel === "main" ? "ATAC is up to date." : u.install === "desktop" ? "There are no releases yet." : "There are no releases yet. Switch to Main to follow every change."}</p>
        )
      )}

      <Alert>{u.status === "failed" && u.error ? `The update didn't work, so ATAC stayed on ${u.version}. ${u.error}` : error}</Alert>
    </div>
  );
}
