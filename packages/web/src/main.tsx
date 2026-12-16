import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./index.css";
import { navigate } from "./router.ts";
import "./theme.ts";
import "./viewport.ts";

/**
 * On this machine ATAC lives at atac.localhost, so task previews at <task>.atac.localhost are the same site and
 * their cookie works inside the Preview tab in every browser. Browsers that can't resolve atac.localhost, such as
 * Safari before macOS 26, stay on localhost. The session comes along through a one-time code.
 */
async function moveToAtacLocalhost(): Promise<boolean> {
  if (!/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname)) return false;
  const target = `${location.protocol}//atac.localhost${location.port ? `:${location.port}` : ""}`;
  try {
    await fetch(`${target}/icon.svg`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(1500) });
  } catch {
    return false;
  }
  const next = location.pathname + location.search + location.hash;
  const res = await fetch("/api/auth/handoff", { method: "POST" }).catch(() => null);
  const code = res?.ok ? ((await res.json()) as { code: string }).code : null;
  location.replace(code ? `${target}/auth/handoff?code=${encodeURIComponent(code)}&next=${encodeURIComponent(next)}` : target + next);
  return true;
}

void moveToAtacLocalhost().then((moved) => {
  if (moved) return;
  if ("serviceWorker" in navigator && isSecureContext) {
    void navigator.serviceWorker.register("/sw.js").catch(() => {});
    // A tapped notification opens its thread here when this window isn't under the worker's control yet.
    navigator.serviceWorker.addEventListener("message", (e) => e.data?.type === "navigate" && navigate(new URL(e.data.url).pathname));
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
