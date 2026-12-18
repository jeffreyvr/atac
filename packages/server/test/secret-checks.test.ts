import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSecrets, githubRepos } from "../src/secret-checks.ts";

const tokens: Record<string, { repos: string[]; scopes?: string }> = {
  ghp_good: { repos: ["acme/private-lib", "acme/ui"], scopes: "repo, read:packages" },
  ghp_noscope: { repos: ["acme/private-lib", "acme/ui"], scopes: "repo" },
  github_pat_fine: { repos: ["acme/ui"] },
};
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
  if (url.host === "registry.npmjs.org") return new Response(token === "npm_" + "a".repeat(36) ? '{"username":"me"}' : "{}", { status: token.startsWith("npm_a") ? 200 : 401 });
  if (token === "ghp_offline") throw new TypeError("fetch failed");
  const who = tokens[token];
  if (!who) return new Response("{}", { status: 401 });
  const headers: Record<string, string> = who.scopes === undefined ? {} : { "x-oauth-scopes": who.scopes };
  if (url.pathname === "/user") return new Response('{"login":"me"}', { headers });
  const repo = url.pathname.replace("/repos/", "");
  return new Response("{}", { status: who.repos.includes(repo) ? 200 : 404, headers });
}) as typeof fetch;

const project = () => {
  const dir = mkdtempSync(join(tmpdir(), "atac-secret-checks-"));
  writeFileSync(
    join(dir, "composer.json"),
    JSON.stringify({ repositories: [{ type: "vcs", url: "git@github.com:acme/private-lib.git" }, { type: "composer", url: "https://satis.example.com" }] }),
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { ui: "github:acme/ui#v2", left: "^1.0.0" }, devDependencies: { x: "git+https://github.com/acme/tools.git" } }));
  return dir;
};

describe("checkSecrets", () => {
  test("finds the GitHub repositories dependencies come from", () => {
    expect(githubRepos([project()]).sort()).toEqual(["acme/private-lib", "acme/tools", "acme/ui"]);
  });

  test("accepts a GitHub token that reads every dependency repository", async () => {
    const dir = project();
    writeFileSync(join(dir, "package.json"), "{}");
    await checkSecrets({ GH_TOKEN: "ghp_good" }, [dir], fakeFetch);
  });

  test("says which repositories a GitHub token can't read", async () => {
    await expect(checkSecrets({ GH_TOKEN: "github_pat_fine" }, [project()], fakeFetch)).rejects.toThrow(
      "GH_TOKEN can't read acme/private-lib, acme/tools, which the project's dependencies come from.",
    );
  });

  test("rejects a token GitHub doesn't accept, recognized by its name or its prefix", async () => {
    await expect(checkSecrets({ GITHUB_TOKEN: "nope" }, [], fakeFetch)).rejects.toThrow("GitHub doesn't accept GITHUB_TOKEN. The token is wrong, expired or revoked.");
    await expect(checkSecrets({ PRIVATE_KEY: "ghp_revoked" }, [], fakeFetch)).rejects.toThrow("GitHub doesn't accept PRIVATE_KEY");
  });

  test("asks for read:packages when the project installs from GitHub Packages", async () => {
    const dir = project();
    writeFileSync(join(dir, "package.json"), "{}");
    writeFileSync(join(dir, "composer.json"), "{}");
    writeFileSync(join(dir, ".npmrc"), "@acme:registry=https://npm.pkg.github.com\n");
    await expect(checkSecrets({ GH_TOKEN: "ghp_noscope" }, [dir], fakeFetch)).rejects.toThrow("GH_TOKEN lacks the read:packages scope");
    await checkSecrets({ GH_TOKEN: "ghp_good" }, [dir], fakeFetch);
    await expect(checkSecrets({ GH_TOKEN: "github_pat_fine" }, [dir], fakeFetch)).rejects.toThrow("GitHub Packages at npm.pkg.github.com accepts only classic tokens");
  });

  test("checks COMPOSER_AUTH's JSON and the GitHub token in it", async () => {
    await expect(checkSecrets({ COMPOSER_AUTH: "{github-oauth" }, [], fakeFetch)).rejects.toThrow("COMPOSER_AUTH isn't valid JSON");
    await expect(checkSecrets({ COMPOSER_AUTH: '{"github-oauth":{"github.com":"bad"}}' }, [], fakeFetch)).rejects.toThrow("GitHub doesn't accept The GitHub token in COMPOSER_AUTH");
    await checkSecrets({ COMPOSER_AUTH: '{"http-basic":{"repo.example.com":{"username":"u","password":"p"}}}' }, [], fakeFetch);
  });

  test("rejects an npm token npm doesn't accept", async () => {
    await checkSecrets({ NPM_TOKEN: "npm_" + "a".repeat(36) }, [], fakeFetch);
    await expect(checkSecrets({ NPM_TOKEN: "npm_" + "b".repeat(36) }, [], fakeFetch)).rejects.toThrow("npm doesn't accept NPM_TOKEN");
  });

  test("lets secrets through when the service can't be reached, and leaves other secrets alone", async () => {
    await checkSecrets({ GH_TOKEN: "ghp_offline", LICENSE_KEY: "anything" }, [project()], fakeFetch);
  });
});
