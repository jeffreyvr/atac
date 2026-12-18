import { describe, expect, test } from "bun:test";
import { publicOrigin } from "../src/previews.ts";

describe("publicOrigin", () => {
  const req = (headers: Record<string, string> = {}) => new Request("http://abc.preview.example.com/x", { headers });
  const caddy = { "x-forwarded-proto": "https", "x-forwarded-host": "abc.preview.example.com" };

  test("trusts forwarded headers from a proxy on this machine", () => {
    expect(publicOrigin(req(caddy), "127.0.0.1", false)).toEqual({ proto: "https", host: "abc.preview.example.com", port: "443" });
    expect(publicOrigin(req({ ...caddy, "x-forwarded-port": "8443" }), "::1", false).port).toBe("8443");
    expect(publicOrigin(req({ "x-forwarded-proto": "https, http" }), "::ffff:127.0.0.1", false).proto).toBe("https");
  });

  test("ignores forwarded headers from anyone else", () => {
    expect(publicOrigin(req(caddy), "203.0.113.9", true)).toEqual({ proto: "http", host: "abc.preview.example.com", port: "80" });
  });

  test("a local proxy that sends no scheme serves ATAC's https origin, except on localhost", () => {
    expect(publicOrigin(req(), "127.0.0.1", true).proto).toBe("https");
    expect(publicOrigin(new Request("http://abc.localhost:7777/"), "127.0.0.1", true)).toEqual({ proto: "http", host: "abc.localhost:7777", port: "7777" });
  });
});
