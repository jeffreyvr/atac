import { UserError } from "./errors.ts";
import * as gitOps from "./git.ts";
import type { GitHub } from "./github.ts";
import type { Merge, TaskManager } from "./tasks.ts";

export class Publisher {
  constructor(
    private tasks: TaskManager,
    private github: GitHub,
  ) {
    tasks.mergeApproved = (id, merge, message) => this.merge(id, merge, message);
  }

  private open(taskId: string) {
    const task = this.tasks.getTask(taskId);
    const worktree = this.tasks.worktree(taskId);
    if (!worktree) throw new UserError("This task is closed");
    return { task, worktree };
  }

  private async origin(path: string): Promise<string> {
    const url = await gitOps.originUrl(path);
    if (!url) throw new UserError("The project has no origin remote to push to. Add one in the project folder with git remote add origin <url>.");
    return url;
  }

  private async pushRef(path: string, url: string, branch: string, refspec: string[]) {
    try {
      await gitOps.git(path, [...(await this.github.gitAuthArgs(url)), "push", "-q", ...refspec]);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/rejected|non-fast-forward|fetch first/.test(message))
        throw new UserError(`origin has commits on ${branch} that this server doesn't. Ask the agent to pull them in, then try again.`);
      throw this.remoteError(url, `Pushing ${branch}`, message);
    }
  }

  private remoteError(url: string, action: string, message: string) {
    if (/Authentication failed|could not read Username|Permission denied|403/.test(message))
      return new UserError(`${new URL(url.replace(/^git@([^:]+):/, "ssh://$1/")).host} refused ${action.toLowerCase()}. Connect GitHub in Settings, then Git & GitHub.`);
    return new UserError(`${action} failed: ${message.split("\n").slice(-2).join(" ")}`);
  }

  // Merging and then finding that origin moved on would leave the merge stuck in the project folder with the task already
  // closed, so bring the base branch up to date with origin first. A failure here leaves the task open to try again.
  private async catchUpWithOrigin(repo: string, url: string, baseRef: string) {
    try {
      await gitOps.git(repo, [...(await this.github.gitAuthArgs(url)), "fetch", "-q", "origin", `refs/heads/${baseRef}`]);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/couldn't find remote ref/.test(message)) return;
      throw this.remoteError(url, `Fetching ${baseRef} from origin`, message);
    }
    const theirs = (await gitOps.git(repo, ["rev-parse", "FETCH_HEAD"])).trim();
    const head = `refs/heads/${baseRef}`;
    const isAncestor = (a: string, b: string) => gitOps.git(repo, ["merge-base", "--is-ancestor", a, b]).then(() => true, () => false);
    if (await isAncestor(theirs, head)) return;
    if (!(await isAncestor(head, theirs)))
      throw new UserError(
        `${baseRef} in the project folder and ${baseRef} on origin both have commits the other doesn't. Pull origin's ${baseRef} into the project folder, then merge again.`,
      );
    if ((await gitOps.mergeMode(repo, baseRef)) === "folder") await gitOps.git(repo, ["merge", "--ff-only", "-q", theirs]);
    else await gitOps.moveBranchIfAt(repo, baseRef, theirs, (await gitOps.git(repo, ["rev-parse", `refs/heads/${baseRef}`])).trim());
  }

  async push(taskId: string, message?: unknown): Promise<{ branch: string } | { delegated: true }> {
    const { task, worktree } = this.open(taskId);
    const text = commitMessage(message);
    if (!text) await this.origin(worktree);
    if (!text) return this.delegate(taskId, "Push branch", "push_branch with a commit message");
    await this.replaceRemoteBranch(task, worktree, text);
    return { branch: task.branch };
  }

  private async replaceRemoteBranch(task: { branch: string; baseRef: string }, worktree: string, message: string) {
    const url = await this.origin(worktree);
    await gitOps.checkpoint(worktree, "ATAC: changes before push");
    const commit = await gitOps.squashCommit(worktree, task.baseRef, message);
    await this.pushRef(worktree, url, task.branch, ["--force", "origin", `${commit}:refs/heads/${task.branch}`]);
  }

  async pullRequest(taskId: string, input: { title?: unknown; body?: unknown } = {}): Promise<{ url: string; number: number } | { delegated: true }> {
    const { task, worktree } = this.open(taskId);
    const repo = gitOps.githubRepo(await this.origin(worktree));
    if (!repo) throw new UserError("Pull requests need the project's origin to be a GitHub repository");
    const title = clip(input.title, 200);
    if (!title) return this.delegate(taskId, "Open PR", "open_pull_request with a title and a description");
    const body = clip(input.body, 20_000);
    await this.replaceRemoteBranch(task, worktree, body ? `${title}\n\n${body}` : title);
    const pr =
      (await this.github.findPullRequest(repo, task.branch)) ??
      (await this.github.createPullRequest(repo, { head: task.branch, base: task.baseRef, title, body: body || "Opened from ATAC." }));
    this.tasks.note(taskId, `Pull request #${pr.number}: ${pr.url}`, "success");
    return pr;
  }

  async merge(taskId: string, { push, keepOpen }: Merge, message?: unknown): Promise<{ pushed: boolean } | { delegated: true }> {
    const task = this.tasks.getTask(taskId);
    const project = this.tasks.listProjects().find((p) => p.id === task.projectId);
    const url = push && project ? await this.origin(project.path) : "";
    const text = commitMessage(message);
    if (project) await gitOps.mergeMode(project.path, task.baseRef);
    if (url && project) await this.catchUpWithOrigin(project.path, url, task.baseRef);
    if (!text) return this.delegate(taskId, "Merge", `merge_into_base with a commit message${push ? " and push set to true" : ""}`, { push, keepOpen });
    await (keepOpen ? this.tasks.mergeAndContinue(taskId, text) : this.tasks.merge(taskId, text));
    const goingOn = keepOpen ? " The task stays open for what's next, and Review shows only the changes from here on." : "";
    if (!push || !project) {
      if (keepOpen) this.tasks.note(taskId, `Merged into ${task.baseRef}.${goingOn}`, "success");
      return { pushed: false };
    }
    try {
      await this.pushRef(project.path, url, task.baseRef, ["origin", task.baseRef]);
    } catch (e) {
      const reason = e instanceof Error ? e.message.replace(/ Ask the agent.*$/, "") : String(e);
      throw new UserError(`Merged into ${task.baseRef}, but pushing it failed. ${reason} Pull and push ${task.baseRef} from the project folder.`);
    }
    this.tasks.note(taskId, `Merged into ${task.baseRef} and pushed it to origin.${goingOn}`, "success");
    return { pushed: true };
  }

  private delegate(taskId: string, button: string, call: string, merge?: Merge): { delegated: true } {
    const text =
      `The user pressed ${button} in Review. Call the atac tool ${call}, describing all the changes on the branch.` +
      (merge ? " The user already approved the merge, so it goes ahead without asking again." : "") +
      (merge?.keepOpen ? " The task stays open after the merge, so the user can go on to the next change here." : "");
    this.tasks.askAgentToPublish(taskId, `${button} from Review`, text, merge);
    return { delegated: true };
  }
}

const clip = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : "");
export const commitMessage = (v: unknown) => clip(v, 10_000);
