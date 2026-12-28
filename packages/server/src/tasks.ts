import type { Database } from "bun:sqlite";
import { selectChoices, type AgentConfig, type PermissionOption, type Project, type SessionConfigOption, type SecretRequestItem, type Task, type TaskEvent, type TaskEventData, type TaskStatus, type ToolCallUpdate } from "@atac/shared";
import { existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { AgentProcess, parseConfig, type AgentStore } from "./agents.ts";
import type { McpServer } from "@agentclientprotocol/sdk/unstable";
import { UserError } from "./errors.ts";
import * as gitOps from "./git.ts";
import { findProjectIcon } from "./icons.ts";
import { resolveAttachments, type Attachment } from "./uploads.ts";

export type PreviewSetupState = { attempt: number; origin: string };

type TaskRow = {
  id: string;
  project_id: string;
  title: string;
  agent_id: string;
  branch: string;
  base_ref: string;
  worktree: string;
  acp_session_id: string | null;
  status: TaskStatus;
  config: string;
  archived_at: number | null;
  queue: string;
  created_at: number;
  updated_at: number;
};

export type Merge = { push: boolean; keepOpen: boolean };
type Queued = { id: string; text: string; files: Attachment[] };
const readQueue = (r: TaskRow) => JSON.parse(r.queue) as Queued[];
const publicFiles = (files: Attachment[]) => files.map(({ name, relPath, type, size }) => ({ name, relPath, type, size }));

const toTask = (r: TaskRow): Task => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  agentId: r.agent_id,
  branch: r.branch,
  baseRef: r.base_ref,
  worktree: r.worktree,
  status: r.status,
  config: JSON.parse(r.config) as AgentConfig,
  archived: r.archived_at !== null,
  queued: readQueue(r).map((q) => ({ id: q.id, text: q.text, attachments: publicFiles(q.files) })),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";

/** What the agent is waiting on: a permission prompt, or a form for the secrets named in it. */
type Question = { kind: "permission" } | { kind: "secrets"; names: string[] };

type Listener = { onEvent(taskId: string, event: TaskEvent): void; onTask(task: Task): void; onRemove?(taskId: string): void };

export const AGENT_BRIEF = `You are working in an ATAC task: a git worktree whose chat the user follows in ATAC's web app, often on a phone, without access to your screen or the worktree's files.

- Show the user what you made instead of only describing it. Call the atac MCP tool share_file for an image or file in the worktree, and screenshot_preview to capture the task's running preview, the app ATAC starts with Docker Compose; start_preview starts it, after the user approves. After a visible UI change, when the project has a preview, share a screenshot of the result.
- To debug the preview, read its logs with preview_logs, and request its pages and APIs as the signed-in user with fetch_preview. Run commands in its containers, such as a migration or one test, with preview_exec rather than calling docker yourself, and run the project's tests with run_tests, which uses the x-atac.test block of the Compose file and a throwaway copy of the app, so the tests never touch the preview's data. Neither has a time limit: preview_job waits for a long run. After changing the Compose file, a Dockerfile or dependencies, rebuild it with restart_preview.
- When the preview needs a real secret, such as a license key, API key, or token, call request_secrets. It shows the user a form, keeps the values out of the chat and the worktree, and gives them to the preview as environment variables. Never ask the user to paste a secret into the chat or put it in a file in the worktree.
- Markdown images and links in your replies that use worktree paths, such as ![Login page](docs/login.png), show inline in the chat.
- ATAC commits your changes to this task's branch at the end of every turn, so you don't need to commit. The worktree has its own branch, made from the task's base branch. Don't check out the base branch or merge into it with git; ATAC merges it when the user asks.
- When the user asks to publish the work, use the atac tools: push_branch pushes the branch to origin, open_pull_request also opens a GitHub pull request and returns its link, and merge_into_base asks the user to approve, then ATAC merges the branch after your turn ends.
- Publishing squashes the branch into one commit, and you write its message: push_branch and merge_into_base take a commit message, and open_pull_request uses its title and description. Describe all the changes on the branch, not only the latest turn. A task can stay open after a merge for the next change; the branch then starts over from the base branch, so describe only what changed since that merge: a summary line under 72 characters in the imperative mood, a blank line, then what changed and why.`;

export function latestTurn(events: TaskEvent[]) {
  const start = events.findLastIndex((e) => e.type === "prompt");
  const turn = events.slice(start + 1);
  const reply = turn
    .map((e) => (e.type === "update" && e.update.sessionUpdate === "agent_message_chunk" && e.update.content.type === "text" ? e.update.content.text : ""))
    .join("")
    .trim();
  const resolved = new Set(events.flatMap((e) => (e.type === "permission_resolved" ? [e.requestId] : [])));
  const answered = new Set(events.flatMap((e) => (e.type === "secrets_resolved" ? [e.requestId] : [])));
  return {
    prompt: start >= 0 ? (events[start] as Extract<TaskEvent, { type: "prompt" }>).text : null,
    reply: reply || null,
    stopReason: turn.findLast((e) => e.type === "stop")?.stopReason ?? null,
    error: turn.findLast((e) => e.type === "error")?.message ?? null,
    permission: events.findLast((e): e is Extract<TaskEvent, { type: "permission" }> => e.type === "permission" && !resolved.has(e.requestId))?.toolCall ?? null,
    secrets: events.findLast((e): e is Extract<TaskEvent, { type: "secrets_request" }> => e.type === "secrets_request" && !answered.has(e.requestId))?.secrets.map((x) => x.name) ?? null,
  };
}

export class TaskManager {
  private agents = new Map<string, AgentProcess>();
  private stopping = new Set<string>();
  private shutDown = false;
  private questions = new Map<string, { taskId: string; resolve(answer: any): void } & Question>();
  private mergesAfterTurn = new Map<string, Merge & { message: string }>();
  private mergesFromReview = new Map<string, Merge>();
  mergeApproved: (taskId: string, merge: Merge, message: string) => Promise<unknown> = (id, merge, message) => (merge.keepOpen ? this.mergeAndContinue(id, message) : this.merge(id, message));
  private seqs = new Map<string, number>();
  private listeners = new Set<Listener>();

  constructor(
    private db: Database,
    private dataDir: string,
    readonly agentStore: AgentStore,
  ) {
    for (const row of db.query<TaskRow, []>("SELECT * FROM tasks WHERE status IN ('running', 'waiting')").all()) {
      this.append(row.id, { type: "error", message: "The server restarted while the agent was working" });
      this.setStatus(row.id, "idle");
    }
    for (const { id } of db.query<{ id: string }, []>("SELECT id FROM tasks WHERE queue != '[]'").all()) queueMicrotask(() => this.drain(id));
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  listProjects(): Project[] {
    return this.db
      .query<{ id: string; name: string; path: string; created_at: number; icon: string | null; icon_updated_at: number | null }, []>("SELECT * FROM projects ORDER BY name")
      .all()
      .map((r) => {
        const found = r.icon ? null : findProjectIcon(r.path);
        const version = r.icon ? `c${r.icon_updated_at}` : found?.mtime;
        return { id: r.id, name: r.name, path: r.path, createdAt: r.created_at, icon: version ? `/api/projects/${r.id}/icon?v=${version}` : null, iconUploaded: !!r.icon };
      });
  }

  branches(id: string) {
    return gitOps.listStartableBranches(this.project(id).path);
  }

  projectIcon(id: string): { type: string; bytes: Buffer } | { file: string } | null {
    const project = this.project(id);
    const row = this.db.query<{ icon: string | null }, [string]>("SELECT icon FROM projects WHERE id = ?").get(id);
    const custom = row?.icon ? parseIcon(row.icon) : null;
    if (custom) return custom;
    const file = findProjectIcon(project.path)?.file;
    return file ? { file } : null;
  }

  setProjectIcon(id: string, icon: unknown): Project {
    this.project(id);
    if (icon !== null && (typeof icon !== "string" || !parseIcon(icon))) throw new UserError("Use a PNG, JPEG, or WebP image under 256 KB");
    this.db.run("UPDATE projects SET icon = ?, icon_updated_at = ? WHERE id = ?", [icon, icon ? Date.now() : null, id]);
    return this.project(id);
  }

  async addProject(input: { path: string; name?: string; initGit?: boolean }): Promise<Project> {
    const path = resolve(input.path.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new UserError(`${path} is not a folder`);
    if (!(await gitOps.isRepo(path))) {
      if (!input.initGit) throw new UserError("not_a_repo");
      await gitOps.initRepo(path);
    }
    const id = newId();
    try {
      this.db.run("INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)", [id, input.name?.trim() || basename(path), path, Date.now()]);
    } catch {
      throw new UserError("That folder is already a project");
    }
    return this.project(id);
  }

  async forgetProject(id: string) {
    this.project(id);
    for (const { id: taskId } of this.db.query<{ id: string }, [string]>("SELECT id FROM tasks WHERE project_id = ?").all(id)) await this.remove(taskId);
    this.db.run("DELETE FROM projects WHERE id = ?", [id]);
  }

  async removeArchived(): Promise<number> {
    const ids = this.db.query<{ id: string }, []>("SELECT id FROM tasks WHERE archived_at IS NOT NULL").all();
    for (const { id } of ids) await this.remove(id);
    return ids.length;
  }

  project(id: string): Project {
    const p = this.listProjects().find((p) => p.id === id);
    if (!p) throw new UserError("Project not found");
    return p;
  }

  listTasks(projectId?: string): Task[] {
    const rows = projectId
      ? this.db.query<TaskRow, [string]>("SELECT * FROM tasks WHERE project_id = ? ORDER BY updated_at DESC").all(projectId)
      : this.db.query<TaskRow, []>("SELECT * FROM tasks ORDER BY updated_at DESC").all();
    return rows.map(toTask);
  }

  private row(id: string): TaskRow {
    const row = this.db.query<TaskRow, [string]>("SELECT * FROM tasks WHERE id = ?").get(id);
    if (!row) throw new UserError("Task not found");
    return row;
  }

  getTask(id: string): Task {
    return toTask(this.row(id));
  }

  worktree(id: string): string | null {
    const row = this.row(id);
    return row.status === "merged" || row.status === "discarded" ? null : row.worktree;
  }

  events(taskId: string, after = 0): TaskEvent[] {
    return this.db
      .query<{ seq: number; ts: number; data: string }, [string, number]>("SELECT seq, ts, data FROM events WHERE task_id = ? AND seq > ? ORDER BY seq")
      .all(taskId, after)
      .map((r) => ({ seq: r.seq, ts: r.ts, ...(JSON.parse(r.data) as TaskEventData) }));
  }

  /** The task's events between `after` and `before`, newest first, parsed one row at a time so a caller can stop early. */
  *eventsBackward(taskId: string, { after = 0, before = Number.MAX_SAFE_INTEGER }: { after?: number; before?: number } = {}): Generator<TaskEvent> {
    const rows = this.db
      .query<{ seq: number; ts: number; data: string }, [string, number, number]>(
        "SELECT seq, ts, data FROM events WHERE task_id = ? AND seq > ? AND seq < ? ORDER BY seq DESC",
      )
      .iterate(taskId, after, before);
    for (const r of rows) yield { seq: r.seq, ts: r.ts, ...(JSON.parse(r.data) as TaskEventData) };
  }

  event(taskId: string, seq: number): TaskEvent | null {
    const r = this.db.query<{ seq: number; ts: number; data: string }, [string, number]>("SELECT seq, ts, data FROM events WHERE task_id = ? AND seq = ?").get(taskId, seq);
    return r ? { seq: r.seq, ts: r.ts, ...(JSON.parse(r.data) as TaskEventData) } : null;
  }

  async createTask(input: {
    projectId: string;
    agentId: string;
    prompt: string;
    title?: string;
    label?: string;
    config?: unknown;
    start?: boolean;
    baseRef?: string;
  }): Promise<Task> {
    const project = this.project(input.projectId);
    this.agentStore.spec(input.agentId);
    const config = parseConfig(input.config ?? {});
    const prompt = input.prompt.trim();
    const start = input.start !== false;
    if (start ? !prompt : !prompt && !input.title?.trim()) throw new UserError("Describe the task");

    const id = newId();
    const title = input.title?.trim() || prompt.split("\n")[0]!.slice(0, 80);
    const branch = `atac/${slug(title)}-${id.slice(0, 6)}`;
    const baseRef = input.baseRef?.trim() || (await gitOps.currentBranch(project.path));
    if (baseRef === "HEAD") throw new UserError("The project folder isn't on a branch. Pick a branch to start from.");
    if (baseRef.startsWith("atac/")) throw new UserError("Pick a branch that isn't another task's");
    await gitOps.ensureLocalBranch(project.path, baseRef).catch((e) => {
      throw new UserError(e instanceof Error ? e.message : String(e));
    });
    const worktree = join(this.dataDir, "worktrees", id);
    await gitOps.addWorktree(project.path, worktree, branch, baseRef);

    const now = Date.now();
    this.db.run(
      "INSERT INTO tasks (id, project_id, title, agent_id, branch, base_ref, worktree, status, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?)",
      [id, project.id, title, input.agentId, branch, baseRef, worktree, JSON.stringify(config), now, now],
    );
    if (start) void this.prompt(id, prompt, input.label).catch(() => {});
    return this.getTask(id);
  }

  async attachments(taskId: string, relPaths: unknown): Promise<Attachment[]> {
    const worktree = this.worktree(taskId);
    if (!worktree) throw new UserError("This task is closed");
    return resolveAttachments(worktree, relPaths);
  }

  async prompt(taskId: string, text: string, label?: string, files: Attachment[] = []) {
    const row = this.row(taskId);
    if (row.status === "merged" || row.status === "discarded") throw new UserError("This task is closed");
    if (row.status === "running" || row.status === "waiting") {
      this.setQueue(taskId, [...readQueue(row), { id: newId(), text, files }]);
      return;
    }

    const attachments = publicFiles(files);
    this.append(taskId, { type: "prompt", text, ...(label ? { label } : {}), ...(attachments.length ? { attachments } : {}) });
    this.setStatus(taskId, "running");
    try {
      const agent = await this.ensureAgent(row);
      await this.applyConfig(this.row(taskId), agent);
      const stopReason = await agent.prompt(text, files, this.mcpServers(taskId).length ? AGENT_BRIEF : undefined);
      // The title stays neutral: the user's message often holds instructions or names that don't belong in git history.
      await gitOps.checkpoint(row.worktree, `ATAC: turn ${this.turnCount(taskId)}`);
      this.append(taskId, { type: "stop", stopReason });
      this.setStatus(taskId, "idle");
      this.mergesFromReview.delete(taskId);
      const merge = this.mergesAfterTurn.get(taskId);
      if (merge) {
        this.mergesAfterTurn.delete(taskId);
        try {
          await this.mergeApproved(taskId, merge, merge.message);
          if (!merge.keepOpen) return;
        } catch (e) {
          this.note(taskId, `Couldn't merge: ${e instanceof Error ? e.message : String(e)}`, "warning");
        }
      }
    } catch (error) {
      this.mergesFromReview.delete(taskId);
      if (this.stopping.has(taskId)) return;
      this.append(taskId, { type: "error", message: error instanceof Error ? error.message : String(error) });
      this.setStatus(taskId, "error");
    }
    this.drain(taskId);
  }

  private drain(taskId: string) {
    const row = this.db.query<TaskRow, [string]>("SELECT * FROM tasks WHERE id = ?").get(taskId);
    if (!row || !["idle", "error"].includes(row.status)) return;
    const [next, ...rest] = readQueue(row);
    if (!next) return;
    this.setQueue(taskId, rest);
    void this.prompt(taskId, next.text, undefined, next.files).catch(() => {});
  }

  unqueue(taskId: string, queuedId: string) {
    const queue = readQueue(this.row(taskId));
    if (!queue.some((q) => q.id === queuedId)) throw new UserError("That message was already sent");
    this.setQueue(taskId, queue.filter((q) => q.id !== queuedId));
  }

  sendNow(taskId: string, queuedId: string) {
    const row = this.row(taskId);
    const queue = readQueue(row);
    const item = queue.find((q) => q.id === queuedId);
    if (!item) throw new UserError("That message was already sent");
    this.setQueue(taskId, [item, ...queue.filter((q) => q !== item)]);
    if (row.status === "running" || row.status === "waiting") this.cancel(taskId);
    else this.drain(taskId);
  }

  private setQueue(taskId: string, queue: Queued[]) {
    this.db.run("UPDATE tasks SET queue = ? WHERE id = ?", [JSON.stringify(queue), taskId]);
    const task = this.getTask(taskId);
    for (const l of this.listeners) l.onTask(task);
  }

  private async ensureAgent(row: TaskRow): Promise<AgentProcess> {
    const existing = this.agents.get(row.id);
    if (existing) return existing;
    const spec = this.agentStore.spec(row.agent_id);
    const taskId = row.id;
    const agent = await AgentProcess.start(
      spec,
      row.worktree,
      {
        onUpdate: (update) => this.append(taskId, { type: "update", update }),
        onQuota: (pools) => this.agentStore.reportQuota(row.agent_id, pools),
        onAgentChangedConfig: (changed) => this.agentChangedConfig(taskId, changed),
        onPermission: (toolCall, options, signal) => this.askPermission(taskId, toolCall, options, signal),
        onExit: (message) => {
          this.agents.delete(taskId);
          for (const [id, p] of this.questions) if (p.taskId === taskId) p.resolve(null), this.questions.delete(id);
          if (this.stopping.delete(taskId)) return;
          this.append(taskId, { type: "error", message });
          if (["running", "waiting"].includes(this.row(taskId).status)) this.setStatus(taskId, "error");
        },
      },
      row.acp_session_id,
      this.mcpServers(taskId),
      await this.agentEnv().catch(() => ({})),
    );
    if (this.shutDown) {
      this.stopping.add(taskId);
      agent.kill();
      throw new Error("ATAC is shutting down");
    }
    this.agents.set(taskId, agent);
    this.db.run("UPDATE tasks SET acp_session_id = ? WHERE id = ?", [agent.sessionId, taskId]);
    if (!agent.resumed && agent.configOptions.length) this.agentStore.setOptions(row.agent_id, agent.configOptions);
    return agent;
  }

  private async applyConfig(row: TaskRow, agent: AgentProcess) {
    const wanted = { ...this.agentStore.get(row.agent_id).defaults, ...(JSON.parse(row.config) as AgentConfig) };
    for (const [configId, value] of Object.entries(wanted)) {
      const option = agent.configOptions.find((o) => o.id === configId);
      if (!option || option.currentValue === value) continue;
      const valid = option.type === "boolean" ? typeof value === "boolean" : selectChoices(option).some((c) => c.value === value);
      if (!valid) continue;
      try {
        await agent.setConfig(configId, value);
      } catch (e) {
        this.note(row.id, `Could not set ${option.name} to ${String(value)}: ${e instanceof Error ? e.message : String(e)}`, "warning");
      }
    }
  }

  setConfig(taskId: string, config: unknown) {
    const row = this.row(taskId);
    if (row.status === "merged" || row.status === "discarded") throw new UserError("This task is closed");
    this.db.run("UPDATE tasks SET config = ? WHERE id = ?", [JSON.stringify(parseConfig(config)), taskId]);
    this.setStatus(taskId, row.status);
    const agent = this.agents.get(taskId);
    if (agent) void this.applyConfig(this.row(taskId), agent);
  }

  private agentChangedConfig(taskId: string, changed: SessionConfigOption[]) {
    const config = JSON.parse(this.row(taskId).config) as AgentConfig;
    for (const o of changed) config[o.id] = o.currentValue;
    this.db.run("UPDATE tasks SET config = ? WHERE id = ?", [JSON.stringify(config), taskId]);
    const task = this.getTask(taskId);
    for (const l of this.listeners) l.onTask(task);
  }

  private askPermission(taskId: string, toolCall: ToolCallUpdate, options: PermissionOption[], signal: AbortSignal): Promise<string | null> {
    const requestId = newId();
    return this.ask<string>(
      taskId,
      requestId,
      { kind: "permission" },
      { type: "permission", requestId, toolCall, options },
      (optionId) => ({ type: "permission_resolved", requestId, optionId }),
      signal,
    );
  }

  private ask<T>(
    taskId: string,
    requestId: string,
    question: Question,
    asked: TaskEventData,
    answered: (answer: T | null) => TaskEventData,
    signal?: AbortSignal,
  ): Promise<T | null> {
    return new Promise((resolvePromise) => {
      const finish = (answer: T | null) => {
        if (!this.questions.delete(requestId)) return;
        this.append(taskId, answered(answer));
        if (this.row(taskId).status === "waiting") this.setStatus(taskId, "running");
        resolvePromise(answer);
      };
      this.questions.set(requestId, { taskId, ...question, resolve: finish });
      signal?.addEventListener("abort", () => finish(null), { once: true });
      this.append(taskId, asked);
      this.setStatus(taskId, "waiting");
    });
  }

  answerPermission(taskId: string, requestId: string, optionId: string | null) {
    const pending = this.questions.get(requestId);
    if (!pending || pending.taskId !== taskId || pending.kind !== "permission") throw new UserError("That request was already answered");
    pending.resolve(optionId);
  }

  /**
   * Shows the user a form for secret values in the chat and resolves with the names they saved, or null when they
   * decline. The server saves the values before it answers, so they never pass through here or the event log.
   */
  requestSecrets(taskId: string, reason: string | undefined, secrets: SecretRequestItem[]): Promise<string[] | null> {
    this.assertInTurn(taskId, "Ask for secrets during a turn");
    const names = secrets.map((x) => x.name);
    return this.askOnce(taskId, `secrets:${[...names].sort().join(",")}`, () => {
      const requestId = newId();
      return this.ask<string[]>(
        taskId,
        requestId,
        { kind: "secrets", names },
        { type: "secrets_request", requestId, ...(reason ? { reason } : {}), secrets },
        (provided) => ({ type: "secrets_resolved", requestId, provided }),
      );
    });
  }

  private asking = new Map<string, Promise<unknown>>();

  private askOnce<T>(taskId: string, key: string, ask: () => Promise<T>): Promise<T> {
    const id = `${taskId}:${key}`;
    const pending = this.asking.get(id);
    if (pending) return pending as Promise<T>;
    const asked = ask().finally(() => this.asking.delete(id));
    this.asking.set(id, asked);
    return asked;
  }

  private assertInTurn(taskId: string, message: string) {
    const status = this.row(taskId).status;
    if (status !== "running" && status !== "waiting") throw new UserError(message);
  }

  /** The names a pending secrets request asked for, so the server can check an answer before it saves anything. */
  pendingSecrets(taskId: string, requestId: string): string[] {
    const pending = this.questions.get(requestId);
    if (!pending || pending.taskId !== taskId || pending.kind !== "secrets") throw new UserError("That request was already answered");
    return pending.names;
  }

  answerSecrets(taskId: string, requestId: string, provided: string[] | null) {
    this.pendingSecrets(taskId, requestId);
    this.questions.get(requestId)!.resolve(provided);
  }

  async requestMerge(taskId: string, push: boolean, message: string): Promise<Merge | null> {
    const row = this.row(taskId);
    this.assertInTurn(taskId, "Ask to merge during a turn");
    const preapproved = this.mergesFromReview.get(taskId);
    if (preapproved) {
      this.mergesFromReview.delete(taskId);
      this.mergesAfterTurn.set(taskId, { ...preapproved, message });
      return preapproved;
    }
    const toolCall: ToolCallUpdate = { toolCallId: newId(), title: `Merge into ${row.base_ref}${push ? " and push it to GitHub" : ""}`, kind: "other", status: "pending" };
    const options: PermissionOption[] = [
      { optionId: "merge", name: "Merge", kind: "allow_once" },
      { optionId: "merge_keep_open", name: "Merge and keep going", kind: "allow_always" },
      { optionId: "keep", name: "Don't merge", kind: "reject_once" },
    ];
    const answer = await this.askOnce(taskId, `merge:${push}`, () => this.askPermission(taskId, toolCall, options, new AbortController().signal));
    if (answer !== "merge" && answer !== "merge_keep_open") return null;
    const merge = { push, keepOpen: answer === "merge_keep_open" };
    this.mergesAfterTurn.set(taskId, { ...merge, message });
    return merge;
  }

  private previewsAllowed = new Set<string>();

  async requestPreviewStart(taskId: string): Promise<boolean> {
    if (this.previewsAllowed.has(taskId)) return true;
    this.assertInTurn(taskId, "Ask to start the preview during a turn");
    const toolCall: ToolCallUpdate = { toolCallId: newId(), title: "Start the preview", kind: "execute", status: "pending" };
    const options: PermissionOption[] = [
      { optionId: "start", name: "Start", kind: "allow_once" },
      { optionId: "always", name: "Always in this task", kind: "allow_always" },
      { optionId: "no", name: "Don't start", kind: "reject_once" },
    ];
    const answer = await this.askOnce(taskId, "preview", () => this.askPermission(taskId, toolCall, options, new AbortController().signal));
    if (answer === "always") this.previewsAllowed.add(taskId);
    return answer === "start" || answer === "always";
  }

  askAgentToPublish(taskId: string, label: string, text: string, merge?: Merge) {
    const row = this.row(taskId);
    this.assertReviewable(row);
    if (merge) this.mergesFromReview.set(taskId, merge);
    void this.prompt(taskId, text, label).catch(() => {});
  }

  cancel(taskId: string) {
    this.mergesAfterTurn.delete(taskId);
    this.mergesFromReview.delete(taskId);
    for (const p of [...this.questions.values()]) if (p.taskId === taskId) p.resolve(null);
    this.agents.get(taskId)?.cancel();
  }

  async diff(taskId: string): Promise<string> {
    const row = this.row(taskId);
    if (row.status === "merged" || row.status === "discarded" || !existsSync(row.worktree)) return "";
    return gitOps.diff(row.worktree, row.base_ref).catch((e) => {
      if (!existsSync(join(row.worktree, ".git"))) return "";
      throw e;
    });
  }

  async revertFile(taskId: string, file: string) {
    const row = this.row(taskId);
    this.assertReviewable(row);
    await gitOps.revertFile(row.worktree, row.base_ref, file);
    this.setStatus(taskId, row.status);
  }

  async merge(taskId: string, message: string) {
    await this.close(await this.squashIntoBase(taskId, message), "merged");
  }

  async mergeAndContinue(taskId: string, message: string) {
    const row = await this.squashIntoBase(taskId, message);
    await gitOps.restartFromBase(row.worktree, row.base_ref);
    this.setStatus(taskId, this.row(taskId).status);
  }

  private async squashIntoBase(taskId: string, message: string): Promise<TaskRow> {
    const row = this.row(taskId);
    this.assertReviewable(row);
    const project = this.project(row.project_id);
    await gitOps.checkpoint(row.worktree, "ATAC: changes before merge");
    await gitOps.merge(project.path, row.base_ref, row.branch, message);
    return row;
  }

  async discard(taskId: string) {
    const row = this.row(taskId);
    if (row.status === "merged" || row.status === "discarded") return;
    await this.close(row, "discarded");
  }

  archive(taskId: string, archived: boolean) {
    const row = this.row(taskId);
    this.db.run("UPDATE tasks SET archived_at = ? WHERE id = ?", [archived ? Date.now() : null, taskId]);
    const task = this.getTask(row.id);
    for (const l of this.listeners) l.onTask(task);
  }

  async remove(taskId: string) {
    const row = this.row(taskId);
    for (const p of [...this.questions.values()]) if (p.taskId === taskId) p.resolve(null);
    if (row.status !== "merged" && row.status !== "discarded") await this.close(row, "discarded");
    this.db.run("DELETE FROM tasks WHERE id = ?", [taskId]);
    this.seqs.delete(taskId);
    for (const l of this.listeners) l.onRemove?.(taskId);
  }

  private assertReviewable(row: TaskRow) {
    if (row.status === "running" || row.status === "waiting") throw new UserError("Wait for the agent to finish, or stop it");
    if (row.status === "merged" || row.status === "discarded") throw new UserError("This task is closed");
  }

  private async close(row: TaskRow, status: "merged" | "discarded") {
    const agent = this.agents.get(row.id);
    if (agent) {
      this.stopping.add(row.id);
      agent.kill();
      this.agents.delete(row.id);
    }
    const project = this.project(row.project_id);
    await gitOps.removeWorktree(project.path, row.worktree, row.branch);
    this.db.run("UPDATE tasks SET queue = '[]' WHERE id = ?", [row.id]);
    this.setStatus(row.id, status);
  }

  shutdown() {
    this.shutDown = true;
    for (const [id, agent] of this.agents) this.stopping.add(id), agent.kill();
  }

  previewSetup(id: string): PreviewSetupState | null {
    const row = this.db.query<{ preview_setup: string | null }, [string]>("SELECT preview_setup FROM tasks WHERE id = ?").get(id);
    return row?.preview_setup ? (JSON.parse(row.preview_setup) as PreviewSetupState) : null;
  }

  setPreviewSetup(id: string, state: PreviewSetupState | null) {
    this.db.run("UPDATE tasks SET preview_setup = ? WHERE id = ?", [state ? JSON.stringify(state) : null, id]);
  }

  mcpServers: (taskId: string) => McpServer[] = () => [];
  /** Extra environment for agents, set by the server: the GitHub token, when shared. */
  agentEnv: () => Promise<Record<string, string>> = async () => ({});

  private turnCount(taskId: string): number {
    return this.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND data LIKE '{"type":"prompt"%'`).get(taskId)?.n ?? 0;
  }

  testRun(taskId: string, data: Omit<Extract<TaskEventData, { type: "test_run" }>, "type">) {
    this.append(taskId, { type: "test_run", ...data });
  }

  media(taskId: string, data: Omit<Extract<TaskEventData, { type: "media" }>, "type">) {
    this.append(taskId, { type: "media", ...data });
  }

  note(taskId: string, message: string, tone: "success" | "info" | "warning" = "info") {
    this.append(taskId, { type: "notice", message, tone });
  }

  private append(taskId: string, data: TaskEventData) {
    let seq = this.seqs.get(taskId);
    if (seq === undefined)
      seq = this.db.query<{ s: number | null }, [string]>("SELECT MAX(seq) AS s FROM events WHERE task_id = ?").get(taskId)?.s ?? 0;
    seq++;
    this.seqs.set(taskId, seq);
    const event = { seq, ts: Date.now(), ...data } as TaskEvent;
    this.db.run("INSERT INTO events (task_id, seq, ts, data) VALUES (?, ?, ?, ?)", [taskId, seq, event.ts, JSON.stringify(data)]);
    for (const l of this.listeners) l.onEvent(taskId, event);
  }

  private setStatus(taskId: string, status: TaskStatus) {
    this.db.run("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?", [status, Date.now(), taskId]);
    const task = this.getTask(taskId);
    for (const l of this.listeners) l.onTask(task);
  }
}

const ICON = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/;
const MAX_ICON_BYTES = 256 * 1024;

function parseIcon(dataUrl: string): { type: string; bytes: Buffer } | null {
  const m = dataUrl.match(ICON);
  if (!m) return null;
  const bytes = Buffer.from(m[2]!, "base64");
  return bytes.length > 0 && bytes.length <= MAX_ICON_BYTES ? { type: m[1]!, bytes } : null;
}
