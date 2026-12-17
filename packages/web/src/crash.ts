declare const __ATAC_VERSION__: string;

export const ISSUES_URL = "https://github.com/jeffreyvr/atac/issues";

export type Crash = { message: string; stack?: string; componentStack?: string };

export function toCrash(error: unknown, componentStack?: string | null): Crash {
  if (error instanceof Error) return { message: `${error.name}: ${error.message}`, stack: error.stack, componentStack: componentStack ?? undefined };
  return { message: String(error), componentStack: componentStack ?? undefined };
}

const where = () => ((window as { __ATAC_DESKTOP__?: boolean }).__ATAC_DESKTOP__ ? "Desktop app" : "Browser");

/** Leaves out the server's address, since the report goes on a public issue. */
export function crashDetails(crash?: Crash): string {
  const lines = [`ATAC ${__ATAC_VERSION__}`, `${where()}: ${navigator.userAgent}`, `Page: ${location.pathname}`];
  // V8's stack starts with the message itself; Firefox's and Safari's are only the frames.
  if (crash) lines.push("", crash.stack?.startsWith(crash.message) ? crash.stack : [crash.message, crash.stack ?? ""].join("\n"), crash.componentStack ? `Components:${crash.componentStack}` : "");
  return lines.join("\n").trim();
}

/** GitHub refuses very long URLs, so the details are cut short. */
const MAX_ISSUE_DETAILS = 5000;

export function reportIssueUrl(crash?: Crash): string {
  const title = crash ? `Crash: ${crash.message.slice(0, 120)}` : "";
  const body = `**What happened, and what were you doing?**\n\n\n\n**Details**\n\n\`\`\`\n${crashDetails(crash).slice(0, MAX_ISSUE_DETAILS)}\n\`\`\`\n`;
  return `${ISSUES_URL}/new?${new URLSearchParams({ title, body })}`;
}

let logged = 0;
export function logCrash(crash: Crash) {
  if (++logged > 20) return;
  void fetch("/api/client-errors", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...crash, details: crashDetails() }),
  }).catch(() => {});
}

/** Stops a reload loop when the files are really missing. */
const RELOAD_COOLDOWN_MS = 30_000;

export function watchCrashes() {
  window.addEventListener("error", (e) => logCrash(toCrash(e.error ?? e.message)));
  window.addEventListener("unhandledrejection", (e) => logCrash(toCrash(e.reason)));
  // After ATAC updates, a page opened before the update asks for script files the new build no longer has.
  // Loading the page again gets the new build.
  window.addEventListener("vite:preloadError", (e) => {
    const last = Number(sessionStorage.getItem("atac.preloadReload") ?? 0);
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return;
    e.preventDefault();
    sessionStorage.setItem("atac.preloadReload", String(Date.now()));
    location.reload();
  });
}
