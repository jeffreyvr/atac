import { readFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./errors.ts";

const CHECK_TIMEOUT_MS = 8_000;
const MAX_REPOS = 10;

type Fetch = typeof globalThis.fetch;

const isGitHubToken = (name: string, value: string) =>
  /^(ghp|gho|ghu|ghs|ghr)_|^github_pat_/.test(value) || /^(GH|GITHUB)(_\w+)?_(TOKEN|PAT)$/.test(name.toUpperCase());

export async function checkSecrets(values: Record<string, string>, dirs: string[], fetch: Fetch = globalThis.fetch): Promise<void> {
  const problems: string[] = [];
  const repos = () => githubRepos(dirs);
  const passWhenUnreachable = (): string[] => [];
  for (const [name, value] of Object.entries(values)) {
    const check =
      name.toUpperCase() === "COMPOSER_AUTH"
        ? checkComposerAuth(value, repos(), fetch)
        : isGitHubToken(name, value)
          ? checkGitHubToken(name, value, repos(), packagesNeeded(dirs), fetch)
          : /^npm_[A-Za-z0-9]{20,}$/.test(value)
            ? checkNpmToken(name, value, fetch)
            : null;
    if (check) problems.push(...(await check.catch(passWhenUnreachable)));
  }
  if (problems.length) throw new UserError(problems.join(" "));
}

async function checkGitHubToken(name: string, token: string, repos: string[], packages: boolean, fetch: Fetch): Promise<string[]> {
  const get = (path: string) =>
    fetch(`https://api.github.com${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "atac" },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  const user = await get("/user");
  await user.body?.cancel();
  if (user.status === 401) return [`GitHub doesn't accept ${name}. The token is wrong, expired or revoked.`];
  if (!user.ok) return [];
  const problems: string[] = [];
  const unreadable: string[] = [];
  for (const repo of repos) {
    const res = await get(`/repos/${repo}`);
    await res.body?.cancel();
    if (res.status === 404 || res.status === 403) unreadable.push(repo);
  }
  if (unreadable.length)
    problems.push(`${name} can't read ${unreadable.join(", ")}, which the project's dependencies come from. Give the token read access to ${unreadable.length > 1 ? "those repositories" : "that repository"}. A fine-grained token needs Contents read access, and a classic token needs the repo scope.`);
  // GitHub Packages' npm registry accepts classic tokens only: https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry
  if (packages && token.startsWith("github_pat_"))
    problems.push(`${name} is a fine-grained token, but GitHub Packages at npm.pkg.github.com accepts only classic tokens with the read:packages scope.`);
  else if (packages && !/\b(read|write):packages\b/.test(user.headers.get("x-oauth-scopes") ?? "read:packages"))
    problems.push(`${name} lacks the read:packages scope, which GitHub Packages at npm.pkg.github.com needs.`);
  return problems;
}

async function checkComposerAuth(value: string, repos: string[], fetch: Fetch): Promise<string[]> {
  let auth: any;
  try {
    auth = JSON.parse(value);
  } catch {
    return ["COMPOSER_AUTH isn't valid JSON. It looks like {\"github-oauth\": {\"github.com\": \"<token>\"}}."];
  }
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return ["COMPOSER_AUTH must be a JSON object, such as {\"github-oauth\": {\"github.com\": \"<token>\"}}."];
  const token = auth["github-oauth"]?.["github.com"];
  if (token === undefined) return [];
  if (typeof token !== "string" || !token) return ["COMPOSER_AUTH's github-oauth github.com entry must be a token."];
  return checkGitHubToken("The GitHub token in COMPOSER_AUTH", token, repos, false, fetch);
}

async function checkNpmToken(name: string, token: string, fetch: Fetch): Promise<string[]> {
  const res = await fetch("https://registry.npmjs.org/-/whoami", { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  await res.body?.cancel();
  return res.status === 401 ? [`npm doesn't accept ${name}. The token is wrong, expired or revoked.`] : [];
}

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const GITHUB_REPO = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/?]|$)/;

export function githubRepos(dirs: string[]): string[] {
  const repos = new Set<string>();
  const add = (url: unknown) => {
    const m = typeof url === "string" ? url.match(GITHUB_REPO) : null;
    if (m) repos.add(`${m[1]}/${m[2]}`);
  };
  for (const dir of dirs) {
    try {
      const composer = JSON.parse(readText(join(dir, "composer.json")) ?? "{}");
      const list = Array.isArray(composer.repositories) ? composer.repositories : Object.values(composer.repositories ?? {});
      for (const r of list as any[]) if (r && ["vcs", "git", "github"].includes(r.type)) add(r.url);
    } catch {}
    try {
      const pkg = JSON.parse(readText(join(dir, "package.json")) ?? "{}");
      for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies])
        for (const spec of Object.values(deps ?? {}))
          if (typeof spec === "string") spec.startsWith("github:") ? add(`github.com/${spec.slice(7)}`) : spec.includes("github.com") && add(spec);
    } catch {}
  }
  return [...repos].slice(0, MAX_REPOS);
}

const packagesNeeded = (dirs: string[]) => dirs.some((d) => readText(join(d, ".npmrc"))?.includes("npm.pkg.github.com"));
