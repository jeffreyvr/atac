import type { PreviewDomainState } from "@atac/shared";
import { lookup as dnsLookup } from "node:dns/promises";

export const PING_PATH = "/__atac/ping";
const PROBE_TIMEOUT_MS = 10_000;
const TRIES_WHILE_PROXY_STARTS = 6;
const RETRY_MS_WHILE_PROXY_STARTS = 10_000;

type Deps = { lookup(host: string): Promise<unknown>; fetch: typeof globalThis.fetch };
const defaults: Deps = { lookup: (host) => dnsLookup(host), fetch: globalThis.fetch };

const randomHost = (domain: string) => `${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex")}.${domain}`;

export async function previewDomainProblem(domain: string, nonce: string, deps: Deps = defaults): Promise<string | null> {
  const host = randomHost(domain);
  try {
    await deps.lookup(host);
  } catch {
    return `*.${domain} doesn't resolve. Add a wildcard DNS record for *.${domain} that points at this server.`;
  }
  let res: Response;
  try {
    res = await deps.fetch(`https://${host}${PING_PATH}`, { redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
  } catch (e) {
    return `*.${domain} resolves, but https to ${host} fails with "${e instanceof Error ? e.message : String(e)}". Give the reverse proxy a certificate for *.${domain} and point it at ATAC.`;
  }
  const body = (await res.text().catch(() => "")).trim();
  if (res.ok && body === nonce) return null;
  return `https://${host} answers with HTTP ${res.status}, but not from this ATAC. Point *.${domain} at ATAC in the reverse proxy.`;
}

export class PreviewDomain {
  readonly nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  private current: PreviewDomainState;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    flag: string | undefined,
    origin: string | undefined,
    private apply: (domain: string) => void,
    public deps: Deps = defaults,
  ) {
    const host = origin?.startsWith("https://") ? new URL(origin).hostname : null;
    this.current = flag
      ? { domain: flag, source: "flag", candidate: null, problem: null, checkedAt: null }
      : {
          domain: null,
          source: null,
          candidate: host ? `preview.${host}` : null,
          problem: host ? null : "ATAC has no https --origin, so it has no domain to look for a preview domain under. Set one with --preview-domain or ATAC_PREVIEW_DOMAIN.",
          checkedAt: null,
        };
  }

  state(): PreviewDomainState {
    return this.current;
  }

  async check(): Promise<PreviewDomainState> {
    const { candidate } = this.current;
    if (this.current.source === "flag" || !candidate) return this.current;
    const problem = await previewDomainProblem(candidate, this.nonce, this.deps);
    this.current = { ...this.current, problem, checkedAt: Date.now(), ...(problem ? {} : { domain: candidate, source: "detected" as const }) };
    if (!problem) this.apply(candidate);
    return this.current;
  }

  start(tries = TRIES_WHILE_PROXY_STARTS) {
    if (this.current.source === "flag" || !this.current.candidate) return;
    void this.check().then((s) => {
      if (s.domain || tries <= 1) return;
      this.timer = setTimeout(() => this.start(tries - 1), RETRY_MS_WHILE_PROXY_STARTS);
      this.timer.unref?.();
    });
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }
}
