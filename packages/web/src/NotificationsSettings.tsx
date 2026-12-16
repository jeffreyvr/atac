import { Send } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage, Switch } from "./components/index.ts";
import { Row } from "./Settings.tsx";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "="));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

function unsupported(): string | null {
  if (!isSecureContext) return "Notifications need ATAC on https, or on localhost on this machine.";
  if ("serviceWorker" in navigator && "PushManager" in window) return null;
  if (/iPhone|iPad/.test(navigator.userAgent) && !standalone()) return "On iPhone and iPad, add ATAC to your Home Screen first (Share, Add to Home Screen), then turn notifications on in the installed app.";
  return "This browser can't receive push notifications.";
}

export function NotificationsSettings() {
  const blocked = unsupported();
  const [sub, setSub] = useState<PushSubscription | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (blocked) return;
    void navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then(setSub);
  }, [blocked]);

  async function toggle(on: boolean) {
    setBusy(true);
    setError("");
    setSent(false);
    try {
      const reg = await navigator.serviceWorker.ready;
      if (on) {
        if ((await Notification.requestPermission()) !== "granted")
          throw new Error("Notifications are blocked for ATAC. Allow them in your browser's site settings, then try again.");
        const { publicKey } = await api.pushKey();
        const next = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
        await api.subscribePush(next.toJSON());
        setSub(next);
      } else if (sub) {
        await api.unsubscribePush(sub.endpoint);
        await sub.unsubscribe();
        setSub(null);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (blocked) return <Alert tone="info">{blocked}</Alert>;

  return (
    <div className="space-y-4">
      <div className="divide-y divide-border">
        <Row title="Notify this device" description="When a thread finishes, fails, or needs your answer. Tapping one opens the thread.">
          <Switch checked={!!sub} disabled={busy} onChange={(on) => void toggle(on)} label="Notify this device" />
        </Row>
        {sub && (
          <Row title="Test" description="Sends a notification to every device that has them on.">
            <Button
              size="sm"
              variant="outline"
              icon={Send}
              onClick={() => {
                setError("");
                api.testPush().then(
                  () => setSent(true),
                  (e) => setError(errorMessage(e)),
                );
              }}
            >
              {sent ? "Sent" : "Send a test"}
            </Button>
          </Row>
        )}
      </div>
      <Alert>{error}</Alert>
    </div>
  );
}
