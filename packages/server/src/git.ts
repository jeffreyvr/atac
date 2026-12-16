import { rm } from "node:fs/promises";
import { resolve } from "node:path";

const ATAC = { name: "ATAC", email: "atac@localhost" };
let identity: () => Promise<{ name: string; email: string }> = async () => ATAC;
export function setIdentity(resolve: typeof identity) {
  identity = resolve;
}

export class GitError extends Error {}

export async function git(cwd: string, args: string[]): Promise<string> {
  const { out, err, code } = await run(cwd, args);
  if (code !== 0) throw new GitError(err.trim() || `git ${args[0]} exited with ${code}`);
  return out;
}

async function run(cwd: string, args: string[]) {
  const { name, email } = await identity().catch(() => ATAC);
  const config = ["-c", `user.name=${name}`, "-c", `user.email=${email}`, "-c", "commit.gpgsign=false"];
  const proc = Bun.spawn(["git", ...config, ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

export async function isRepo(path: string): Promise<boolean> {
  try {
    return (await git(path, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
  } catch {
    return false;
  }
}

export async function initRepo(path: string) {
  await git(path, ["init", "-q"]);
  await git(path, ["add", "-A"]);
  await git(path, ["commit", "-q", "--allow-empty", "-m", "Initial commit"]);
}

export async function currentBranch(path: string): Promise<string> {
  return (await git(path, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
}

export async function listStartableBranches(repo: string): Promise<{ current: string; branches: { name: string; remote: boolean }[] }> {
  const refs = async (prefix: string) => (await git(repo, ["for-each-ref", "--format=%(refname)", prefix]).catch(() => "")).split("\n").filter(Boolean);
  const local = (await refs("refs/heads/")).map((r) => r.slice("refs/heads/".length));
  const remote = (await refs("refs/remotes/origin/")).map((r) => r.slice("refs/remotes/origin/".length)).filter((b) => b !== "HEAD" && !local.includes(b));
  const current = await currentBranch(repo).catch(() => "");
  const ours = local.filter((b) => !b.startsWith("atac/"));
  return { current, branches: [...ours.map((name) => ({ name, remote: false })), ...remote.map((name) => ({ name, remote: true }))] };
}

export async function ensureLocalBranch(repo: string, name: string) {
  const has = (ref: string) => git(repo, ["show-ref", "--verify", "-q", ref]).then(() => true, () => false);
  if (await has(`refs/heads/${name}`)) return;
  if (!(await has(`refs/remotes/origin/${name}`))) throw new GitError(`There is no branch called ${name}`);
  await git(repo, ["branch", "-q", name, `origin/${name}`]);
}

async function checkedOutIn(repo: string, branch: string): Promise<string | null> {
  const list = await git(repo, ["worktree", "list", "--porcelain"]);
  for (const entry of list.split("\n\n")) {
    const path = entry.match(/^worktree (.+)$/m)?.[1];
    if (path && entry.split("\n").includes(`branch refs/heads/${branch}`)) return path;
  }
  return null;
}

const samePath = (a: string, b: string) => resolve(a) === resolve(b);

export async function addWorktree(repo: string, dir: string, branch: string, baseRef: string) {
  await git(repo, ["worktree", "add", "-q", "-b", branch, dir, baseRef]);
}

export async function removeWorktree(repo: string, dir: string, branch: string) {
  await git(repo, ["worktree", "remove", "--force", dir]).catch(() => {});
  await git(repo, ["worktree", "prune"]);
  await git(repo, ["branch", "-D", branch]).catch(() => {});
}

export async function checkpoint(worktree: string, message: string): Promise<boolean> {
  await git(worktree, ["add", "-A"]);
  const staged = await git(worktree, ["diff", "--cached", "--name-only"]);
  if (!staged.trim()) return false;
  await git(worktree, ["commit", "-q", "-m", message]);
  return true;
}

export async function diff(worktree: string, baseRef: string): Promise<string> {
  await git(worktree, ["add", "-A", "--intent-to-add"]);
  const mergeBase = (await git(worktree, ["merge-base", baseRef, "HEAD"])).trim();
  return git(worktree, ["diff", "--no-color", "--find-renames", mergeBase]);
}

export async function revertFile(worktree: string, baseRef: string, file: string) {
  const mergeBase = (await git(worktree, ["merge-base", baseRef, "HEAD"])).trim();
  const existed = await git(worktree, ["cat-file", "-e", `${mergeBase}:${file}`]).then(
    () => true,
    () => false,
  );
  if (existed) await git(worktree, ["checkout", mergeBase, "--", file]);
  else await git(worktree, ["rm", "-q", "-f", "--", file]);
  await checkpoint(worktree, `Revert ${file}`);
}

export type MergeMode = "folder" | "ref";

export async function mergeMode(repo: string, baseRef: string): Promise<MergeMode> {
  const where = await checkedOutIn(repo, baseRef);
  if (!where) return "ref";
  if (!samePath(where, repo)) throw new GitError(`${baseRef} is checked out in ${where}. Check out another branch there, then merge again.`);
  // Each line is "XY path"; trimming the whole output would eat the first line's status column.
  const changed = (await git(repo, ["status", "--porcelain", "--untracked-files=no"])).split("\n").filter(Boolean).map((l) => l.slice(3));
  if (changed.length) throw new GitError(`The project folder has uncommitted changes in ${fileList(changed)}. Commit or stash them there, then merge again.`);
  return "folder";
}

export async function moveBranchIfAt(repo: string, branch: string, commit: string, ifAt: string) {
  await git(repo, ["update-ref", "-m", "ATAC", `refs/heads/${branch}`, commit, ifAt]);
}

export async function merge(repo: string, baseRef: string, branch: string, message: string) {
  if ((await mergeMode(repo, baseRef)) === "ref") return squashMergeWithoutCheckout(repo, baseRef, branch, message);
  try {
    await git(repo, ["merge", "--squash", "-q", branch]);
  } catch (e) {
    // A failed squash leaves conflicted files and a SQUASH_MSG behind; undo both so the folder stays as it was.
    const conflicts = (await git(repo, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "")).trim().split("\n").filter(Boolean);
    await git(repo, ["reset", "-q", "--merge"]).catch(() => {});
    await clearSquashMessage(repo);
    if (conflicts.length) throw new GitError(`The task's changes conflict with ${baseRef} in ${fileList(conflicts)}. Ask the agent to merge ${baseRef} into its branch and resolve them, then merge again.`);
    throw e;
  }
  const staged = await git(repo, ["diff", "--cached", "--name-only"]);
  if (staged.trim()) await git(repo, ["commit", "-q", "-m", message]);
  await clearSquashMessage(repo);
}

const MERGE_TREE_CONFLICT = 1;

async function squashMergeWithoutCheckout(repo: string, baseRef: string, branch: string, message: string) {
  const base = (await git(repo, ["rev-parse", `refs/heads/${baseRef}`])).trim();
  const { out, err, code } = await run(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", base, `refs/heads/${branch}`]);
  if (code === MERGE_TREE_CONFLICT) {
    const conflicts = [...new Set(out.split("\n").slice(1).filter(Boolean))];
    throw new GitError(`The task's changes conflict with ${baseRef} in ${fileList(conflicts)}. Ask the agent to merge ${baseRef} into its branch and resolve them, then merge again.`);
  }
  if (code !== 0) throw new GitError(err.trim() || `git merge-tree exited with ${code}`);
  const tree = out.split("\n")[0]!.trim();
  if (tree === (await git(repo, ["rev-parse", `${base}^{tree}`])).trim()) return;
  const commit = (await git(repo, ["commit-tree", tree, "-p", base, "-m", message])).trim();
  await moveBranchIfAt(repo, baseRef, commit, base);
}

async function clearSquashMessage(repo: string) {
  const path = (await git(repo, ["rev-parse", "--git-path", "SQUASH_MSG"]).catch(() => "")).trim();
  if (path) await rm(resolve(repo, path), { force: true });
}

export async function restartFromBase(worktree: string, baseRef: string) {
  await git(worktree, ["reset", "-q", "--hard", baseRef]);
}

export async function squashCommit(worktree: string, baseRef: string, message: string): Promise<string> {
  const mergeBase = (await git(worktree, ["merge-base", baseRef, "HEAD"])).trim();
  return (await git(worktree, ["commit-tree", "HEAD^{tree}", "-p", mergeBase, "-m", message])).trim();
}

export async function originUrl(path: string): Promise<string> {
  return (await git(path, ["remote", "get-url", "origin"]).catch(() => "")).trim();
}

export function githubRepo(url: string): string | null {
  return url.match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] ?? null;
}

const fileList = (files: string[]) => (files.length > 3 ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more` : files.join(", "));
