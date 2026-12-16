import type { GitHubState, GitIdentity } from "@atac/shared";
import { Building2, ExternalLink, GitBranch, LogOut, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, CopyButton, errorMessage, Input, Switch } from "./components/index.ts";
import { Row } from "./Settings.tsx";

export function GitHubSettings() {
  const [state, setState] = useState<GitHubState | null>(null);
  const [identity, setIdentity] = useState<GitIdentity>({ name: "", email: "", source: "default" });
  const [clientId, setClientId] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const run = async (fn: () => Promise<GitHubState>) => {
    setError("");
    try {
      setState(await fn());
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  useEffect(() => {
    void run(api.github);
    api.gitIdentity().then(setIdentity, () => {});
  }, []);
  useRefetchWhenVisible(() => void api.github().then(setState, () => {}));

  const waiting = !!state?.device && !state.device.error;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(async () => {
      const next = await api.github().catch(() => null);
      if (!next) return;
      setState(next);
      if (next.connected) void api.gitIdentity().then(setIdentity);
    }, 3000);
    return () => clearInterval(t);
  }, [waiting]);

  async function saveIdentity(next: Pick<GitIdentity, "name" | "email"> = identity) {
    setError("");
    setSaved(false);
    try {
      setIdentity(await api.setGitIdentity(next));
      setSaved(next.name !== "");
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="space-y-8">
      <div className="divide-y divide-border">
        <Row title="GitHub" description={state?.connected ? githubDetail(state) : "To clone your repositories, push branches, and open pull requests."}>
          {state?.connected ? (
            state.source === "atac" && (
              <div className="flex flex-wrap justify-end gap-2">
                {!state.device && (
                  <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => run(api.startGitHubSignIn)}>
                    Reconnect
                  </Button>
                )}
                <Button size="sm" variant="outline" icon={LogOut} onClick={() => run(api.disconnectGitHub)}>
                  Disconnect
                </Button>
              </div>
            )
          ) : (
            !state?.device && (
              <Button size="sm" variant="primary" icon={GitBranch} disabled={!state?.clientId} onClick={() => run(api.startGitHubSignIn)}>
                Connect GitHub
              </Button>
            )
          )}
        </Row>

        {state?.connected && (
          <Row
            title="Organizations"
            description={
              <>
                {state.orgs === null ? "GitHub didn't say which organizations this connection can use." : state.orgs.length ? state.orgs.join(", ") : "None yet: only your own repositories."}{" "}
                {state.oauthAppAccessUrl
                  ? "To add one, grant it on GitHub. If the organization restricts apps, GitHub asks its owners to approve; it shows here once they do."
                  : "This sign-in comes from the gh CLI on this server. Change its organizations on GitHub under Settings, Applications, or connect ATAC's own sign-in instead."}
              </>
            }
          >
            {state.oauthAppAccessUrl && (
              <Button size="sm" variant="outline" icon={Building2} onClick={() => window.open(state.oauthAppAccessUrl!, "_blank", "noopener")}>
                Manage access
              </Button>
            )}
          </Row>
        )}

        {state?.connected && (
          <Row
            title="Let agents use GitHub"
            description="Gives agents your GitHub token as GH_TOKEN, so gh and git push work in tasks: reading CI logs, issues, and review comments. They can then do anything your account can on GitHub. Takes effect when a task's agent next starts."
          >
            <Switch checked={state.shareWithAgents} onChange={(on) => run(() => api.shareGitHubWithAgents(on))} label="Let agents use GitHub" />
          </Row>
        )}

        {state?.device && (
          <div className="space-y-3 py-4">
            {state.device.error ? (
              <Alert tone="warning">{state.device.error}</Alert>
            ) : (
              <>
                <p className="text-sm text-muted">
                  Open GitHub on any device and enter this code. This page updates once you approve.
                  {state.connected && " You stay connected as you are until then."}
                </p>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-2xl font-semibold tracking-widest">{state.device.userCode}</span>
                  <CopyButton text={state.device.userCode} label="Copy code" />
                </div>
              </>
            )}
            <div className="flex gap-2">
              {state.device.error ? (
                <Button size="sm" variant="primary" icon={GitBranch} onClick={() => run(api.startGitHubSignIn)}>
                  Try again
                </Button>
              ) : (
                <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => window.open(state.device!.verificationUri, "_blank", "noopener")}>
                  Open GitHub
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => run(api.cancelGitHubSignIn)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {state && !state.connected && !state.clientId && (
          <form
            className="space-y-3 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.setGitHubClientId(clientId));
            }}
          >
            <p className="text-sm text-muted">
              Sign-in needs a GitHub OAuth app. Create one under GitHub, Settings, Developer settings, OAuth Apps, turn on Device Flow, and paste its client ID here. Any callback URL
              works.
            </p>
            <div className="flex gap-2">
              <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Client ID" aria-label="OAuth app client ID" className="flex-1" />
              <Button type="submit" size="sm" variant="outline" disabled={!clientId.trim()}>
                Save
              </Button>
            </div>
          </form>
        )}
      </div>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void saveIdentity();
        }}
      >
        <div>
          <div className="text-sm font-medium">Commit as</div>
          <div className="mt-0.5 text-sm text-muted">
            The name and email on the commits agents make. {SOURCE[identity.source]}
            {identity.source === "saved" && (
              <>
                {" "}
                <button type="button" className="text-fg underline-offset-2 hover:underline" onClick={() => void saveIdentity({ name: "", email: "" })}>
                  Work it out again
                </button>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input value={identity.name} onChange={(e) => (setSaved(false), setIdentity({ ...identity, name: e.target.value }))} placeholder="Name" aria-label="Commit name" />
          <Input value={identity.email} onChange={(e) => (setSaved(false), setIdentity({ ...identity, email: e.target.value }))} placeholder="Email" aria-label="Commit email" />
          <Button type="submit" size="sm" variant="outline" className="sm:h-9" disabled={!identity.name.trim() || !identity.email.trim()}>
            {saved ? "Saved" : "Save"}
          </Button>
        </div>
      </form>

      <Alert>{error}</Alert>
    </div>
  );
}

function useRefetchWhenVisible(refetch: () => void) {
  const latest = useRef(refetch);
  latest.current = refetch;
  useEffect(() => {
    const onChange = () => document.visibilityState === "visible" && latest.current();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
}

const SOURCE: Record<GitIdentity["source"], string> = {
  saved: "You set these.",
  github: "From your GitHub account, with its private noreply email.",
  git: "From this server's git config.",
  default: "Connect GitHub to commit as you.",
};

function githubDetail(s: GitHubState) {
  const who = s.login ? `Signed in as ${s.login}` : "Signed in";
  return s.source === "gh" ? `${who}, through the gh CLI on this server.` : `${who}.`;
}
