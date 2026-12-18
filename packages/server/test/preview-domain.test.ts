import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewDomainProblem } from "../src/preview-domain.ts";
import { startServer } from "../src/server.ts";

describe("finding the preview domain", () => {
  const root = mkdtempSync(join(tmpdir(), "atac-preview-domain-"));
  const servers: ReturnType<typeof startServer>[] = [];
  afterAll(() => {
    for (const s of servers) s.stop();
    rmSync(root, { recursive: true, force: true });
  });

  const start = (name: string, opts: { origins?: string[]; previewDomain?: string }) => {
    const app = startServer({ dataDir: join(root, name), host: "127.0.0.1", port: 0, localToken: "t", agents: [], ...opts });
    servers.push(app);
    return app;
  };
  const viaWildcardProxy = (app: ReturnType<typeof startServer>) => ({
    lookup: async () => ({ address: "127.0.0.1" }),
    fetch: (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      return fetch(`http://127.0.0.1:${app.server.port}${u.pathname}`, { headers: { host: u.host } });
    }) as typeof fetch,
  });
  const session = async (app: ReturnType<typeof startServer>, origin?: string) => {
    const base = `http://127.0.0.1:${app.server.port}`;
    const cookie = (await fetch(`${base}/auth/local?token=t`, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
    return {
      get: async (path: string) => (await fetch(base + path, { headers: { cookie } })).json(),
      post: async (path: string) => (await fetch(base + path, { method: "POST", headers: { cookie, origin: origin ?? base, "content-type": "application/json" }, body: "{}" })).json(),
    };
  };
  const settled = async (api: Awaited<ReturnType<typeof session>>) => {
    for (let i = 0; i < 100; i++, await Bun.sleep(50)) if ((await api.get("/api/preview-domain")).checkedAt) return;
  };

  test("preview.<origin host> becomes the preview domain once https to it reaches this ATAC", async () => {
    const app = start("found", { origins: ["https://atac.example.test"] });
    const api = await session(app, "https://atac.example.test");
    await settled(api);
    expect(app.previews.matchHost("abcdef123456.preview.atac.example.test")).toBeNull();

    app.previewDomain.deps = viaWildcardProxy(app);
    const found = await api.post("/api/preview-domain");
    expect(found).toMatchObject({ domain: "preview.atac.example.test", source: "detected", candidate: "preview.atac.example.test", problem: null });
    expect(app.previews.matchHost("abcdef123456.preview.atac.example.test")).toBe("abcdef123456");
  });

  test("a domain that reaches another ATAC, or doesn't resolve, isn't used, and the problem says why", async () => {
    const app = start("elsewhere", { origins: ["https://atac.example.test"] });
    const other = start("other", {});
    const api = await session(app, "https://atac.example.test");
    await settled(api);

    app.previewDomain.deps = viaWildcardProxy(other);
    const wrong = await api.post("/api/preview-domain");
    expect(wrong.domain).toBeNull();
    expect(wrong.problem).toMatch(/^https:\/\/[a-f0-9]{12}\.preview\.atac\.example\.test answers with HTTP 200, but not from this ATAC\./);

    app.previewDomain.deps = { ...viaWildcardProxy(app), lookup: async () => Promise.reject(new Error("ENOTFOUND")) };
    expect((await api.post("/api/preview-domain")).problem).toBe(
      "*.preview.atac.example.test doesn't resolve. Add a wildcard DNS record for *.preview.atac.example.test that points at this server.",
    );
    expect(app.previews.matchHost("abcdef123456.preview.atac.example.test")).toBeNull();
  });

  test("--preview-domain wins, and without an https origin there is nothing to check", async () => {
    const flagged = await session(start("flag", { origins: ["https://atac.example.test"], previewDomain: "previews.example.test" }));
    expect(await flagged.get("/api/preview-domain")).toEqual({ domain: "previews.example.test", source: "flag", candidate: null, problem: null, checkedAt: null });

    const plain = await session(start("plain", { origins: ["http://192.168.1.5:7420"] }));
    const state = await plain.get("/api/preview-domain");
    expect(state).toMatchObject({ domain: null, source: null, candidate: null });
    expect(state.problem).toStartWith("ATAC has no https --origin");
  });

  test("a failing https request names the host and the error", async () => {
    const problem = await previewDomainProblem("preview.example.test", "n", {
      lookup: async () => ({}),
      fetch: (async () => Promise.reject(new Error("certificate has expired"))) as unknown as typeof fetch,
    });
    expect(problem).toMatch(/^\*\.preview\.example\.test resolves, but https to [a-f0-9]{12}\.preview\.example\.test fails with "certificate has expired"\./);
  });
});
