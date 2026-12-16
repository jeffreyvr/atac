import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { ExternalLink, Fingerprint, KeyRound } from "lucide-react";
import { useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage, Input, Logo } from "./components/index.ts";
import { navigate } from "./router.ts";

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Mac/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "Browser";
}

const inDesktopApp = !!(window as { __ATAC_DESKTOP__?: boolean }).__ATAC_DESKTOP__;
const SIGN_IN_WITH_BROWSER = "/desktop/sign-in-with-browser";

export function AuthScreen({ hasCredentials, initialCode, onDone }: { hasCredentials: boolean; initialCode?: string; onDone(): void }) {
  const [mode, setMode] = useState<"login" | "pair">(initialCode || !hasCredentials ? "pair" : "login");
  const [code, setCode] = useState(initialCode ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      if (location.pathname !== "/desktop/sign-in") navigate("/", true);
      onDone();
    } catch (e) {
      setError(e instanceof Error && e.name === "NotAllowedError" ? "The passkey prompt was cancelled." : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const login = () =>
    run(async () => {
      const { challengeId, options } = await api.loginOptions();
      await api.loginVerify(challengeId, await startAuthentication({ optionsJSON: options }));
    });

  const pair = () =>
    run(async () => {
      const { challengeId, options } = await api.registerOptions(code);
      await api.registerVerify(challengeId, await startRegistration({ optionsJSON: options }), deviceName());
    });

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-8">
        <div className="space-y-3 text-center">
          <div className="mx-auto flex size-14 items-center justify-center rounded-xl bg-accent text-accent-fg">
            <Logo className="size-7" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{mode === "login" ? "Welcome back" : "Pair this device"}</h1>
            <p className="mt-1 text-sm text-muted">Agent Terminal And Code</p>
          </div>
        </div>

        {inDesktopApp && (
          <div className="space-y-2 text-center">
            <Button variant="primary" icon={ExternalLink} className="w-full" onClick={() => location.assign(SIGN_IN_WITH_BROWSER)}>
              Sign in with your browser
            </Button>
            <p className="text-xs text-muted">Your browser has your passkey, or can pair this server first.</p>
          </div>
        )}
        {mode === "login" ? (
          <div className="space-y-2">
            <Button variant={inDesktopApp ? "secondary" : "primary"} icon={Fingerprint} className="w-full" disabled={busy} onClick={login}>
              Sign in with passkey
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setMode("pair")}>
              Pair a new device
            </Button>
          </div>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void pair();
            }}
          >
            <p className="text-center text-sm text-muted">
              {hasCredentials ? "Run " : "Enter the code the server printed when it started, or run "}
              <code className="rounded-md bg-hover px-1.5 py-0.5 font-mono text-[13px] text-fg">atac pair</code>
              {hasCredentials ? " on the server for a one-time code." : "."} This device then gets its own passkey.
            </p>
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="XXXX-XXXX"
              aria-label="Pairing code"
              autoCapitalize="characters"
              autoComplete="one-time-code"
              className="h-12 text-center text-lg font-medium tracking-[0.3em] tabular-nums uppercase sm:text-lg"
            />
            <Button variant="primary" icon={KeyRound} className="w-full" disabled={busy || code.replace(/\W/g, "").length < 8}>
              Create passkey
            </Button>
            {hasCredentials && (
              <Button type="button" variant="ghost" className="w-full" onClick={() => setMode("login")}>
                I already have a passkey
              </Button>
            )}
          </form>
        )}
        <Alert>{error}</Alert>
      </div>
    </div>
  );
}
