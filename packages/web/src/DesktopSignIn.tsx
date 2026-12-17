import { Monitor } from "lucide-react";
import { useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage } from "./components/index.ts";
import { navigate } from "./router.ts";

export function DesktopSignIn({ port, state, challenge }: { port: number; state: string; challenge: string }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const valid = Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[\w-]{16,128}$/.test(state) && /^[0-9a-f]{64}$/.test(challenge);

  async function approve() {
    setBusy(true);
    setError("");
    try {
      const { code } = await api.desktopCode(challenge);
      setDone(true);
      location.href = `http://127.0.0.1:${port}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div data-tauri-drag-region className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-8">
        <div className="space-y-3 text-center">
          <div className="mx-auto flex size-14 items-center justify-center rounded-xl bg-accent text-accent-fg">
            <Monitor className="size-7" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{done ? "Back to the app" : "Sign in the desktop app?"}</h1>
            <p className="mt-2 text-sm text-muted">
              {!valid
                ? "This sign-in link is incomplete. Start again from the ATAC app."
                : done
                  ? "The ATAC app is signing in. You can close this tab."
                  : `The ATAC app on this computer wants to use ${location.host}. Only continue if you just chose this server in the app.`}
            </p>
          </div>
        </div>
        {valid && !done && (
          <div className="space-y-2">
            <Button variant="primary" className="w-full" disabled={busy} onClick={() => void approve()}>
              Sign in the app
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => navigate("/", true)}>
              Cancel
            </Button>
          </div>
        )}
        <Alert>{error}</Alert>
      </div>
    </div>
  );
}
