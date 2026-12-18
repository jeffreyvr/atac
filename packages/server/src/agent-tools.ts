import type { McpServer } from "@agentclientprotocol/sdk/unstable";
import type { PromptAttachment, SecretRequestItem } from "@atac/shared";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { UserError } from "./errors.ts";
import { worktreeFile } from "./files.ts";
import type { Job } from "./preview-jobs.ts";
import type { PreviewManager } from "./previews.ts";
import { commitMessage, type Publisher } from "./publish.ts";
import { captureScreenshot } from "./screenshot.ts";
import { secretName, type SecretStore } from "./secrets.ts";
import type { TaskManager } from "./tasks.ts";
import { MAX_UPLOAD_BYTES, saveUpload } from "./uploads.ts";

const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== undefined && v !== null ? Math.min(max, Math.max(min, n)) : fallback;
};

const NOT_RUNNING = "The preview isn't running. Start it with start_preview, or, if the project has no preview config yet, ask the user to set one up.";
const MAX_TEXT = 40_000;

function previewPath(v: unknown): string {
  const path = typeof v === "string" && v ? v : "/";
  if (!path.startsWith("/") || path.startsWith("//") || /[\s\\]/.test(path)) throw new UserError("path must be a path on the preview, such as /login");
  return path;
}

const waitMs = (body: Record<string, unknown>) => clamp(body.wait, 0, 3600, 120) * 1000;

function describeJob(job: Job | null): string {
  if (!job) return "The job is gone.";
  const seconds = Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000);
  const where = job.kind === "test" ? (job.isolated ? "the tests, in a throwaway copy of the app," : "the tests, in the preview,") : `\`${job.command}\` in ${job.service}`;
  const state =
    job.status === "running"
      ? `is still running after ${seconds}s. Wait for it with preview_job { "id": "${job.id}" }, or stop it with cancel: true.`
      : job.status === "error"
        ? `couldn't finish after ${seconds}s.`
        : `exited with code ${job.exitCode} after ${seconds}s.`;
  const output = job.output.length > MAX_TEXT ? `(the first ${job.output.length - MAX_TEXT} characters are cut)\n${job.output.slice(-MAX_TEXT)}` : job.output;
  return `Job ${job.id}: ${where} ${state}\n\n${output.trim() ? output : "(no output yet)"}`;
}

const caption = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : undefined);

export class AgentTools {
  private tokens = new Map<string, string>();

  constructor(
    private tasks: TaskManager,
    private previews: PreviewManager,
    private publisher: Publisher,
    private secrets: SecretStore,
    private baseUrl: () => string,
  ) {}

  mcpServer(taskId: string): McpServer {
    let token = [...this.tokens].find(([, id]) => id === taskId)?.[0];
    if (!token) {
      token = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
      this.tokens.set(token, taskId);
    }
    return {
      name: "atac",
      command: process.execPath,
      args: [join(import.meta.dir, "mcp.ts")],
      env: [
        { name: "ATAC_TOOLS_URL", value: this.baseUrl() },
        { name: "ATAC_TOOLS_TOKEN", value: token },
      ],
    };
  }

  async handle(req: Request, tool: string): Promise<Response> {
    const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const taskId = token ? this.tokens.get(token) : undefined;
    if (!taskId) return Response.json({ error: "Unknown tool token" }, { status: 401 });
    if (req.method !== "POST") return Response.json({ error: "Not found" }, { status: 404 });
    const worktree = this.tasks.worktree(taskId);
    if (!worktree) return Response.json({ error: "This task is closed" }, { status: 400 });
    const body = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    if (tool === "screenshot") return Response.json(await this.screenshot(taskId, worktree, body));
    if (tool === "start-preview") return Response.json(await this.startPreview(taskId, false));
    if (tool === "restart-preview") return Response.json(await this.startPreview(taskId, true));
    if (tool === "preview-logs") return Response.json(await this.previewLogs(taskId, body));
    if (tool === "fetch-preview") return Response.json(await this.fetchPreview(taskId, body));
    if (tool === "share") return Response.json(await this.share(taskId, worktree, body));
    if (tool === "request-secrets") return Response.json(await this.requestSecrets(taskId, body));
    if (tool === "preview-exec") return Response.json(await this.previewExec(taskId, body));
    if (tool === "run-tests") return Response.json(await this.runTests(taskId, body));
    if (tool === "preview-job") return Response.json(await this.previewJob(taskId, body));
    if (tool === "push") {
      if (!commitMessage(body.message)) throw new UserError("message is required: the commit message for the whole task");
      const pushed = await this.publisher.push(taskId, body.message);
      return Response.json({ text: "branch" in pushed ? `Pushed ${pushed.branch} to origin.` : "" });
    }
    if (tool === "pull-request") {
      if (!commitMessage(body.title)) throw new UserError("title is required");
      const pr = await this.publisher.pullRequest(taskId, body);
      if (!("url" in pr)) throw new UserError("title is required");
      return Response.json({ text: `Pull request #${pr.number} is open: ${pr.url}. The user sees the link in the chat.` });
    }
    if (tool === "merge") {
      const message = commitMessage(body.message);
      if (!message) throw new UserError("message is required: the commit message for the whole task");
      const approved = await this.tasks.requestMerge(taskId, body.push === true, message);
      return Response.json({
        text: !approved
          ? "The user declined the merge. Keep the work on the branch."
          : approved.keepOpen
            ? "The user approved and keeps the task open. ATAC merges the branch when this turn ends and starts it over from the base branch, so finish your reply without changing more files. The user's next message starts the next change in this same task."
            : "The user approved. ATAC merges the branch when this turn ends, which also closes the task, so finish your reply without changing more files.",
      });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  private async startPreview(taskId: string, restart: boolean) {
    const current = await this.previews.get(taskId);
    if (current.status === "unavailable") throw new UserError(current.error ?? "Docker isn't available on the ATAC host");
    if (current.status === "unconfigured")
      throw new UserError("This project has no preview config yet. Add an x-atac.preview block to .atac/compose.yaml or the project's compose.yaml, then try again.");
    if (current.status === "running" && !restart)
      return { text: `The preview is already running. Take screenshots with screenshot_preview, or use restart_preview to rebuild it with your changes.` };
    if (restart || current.status !== "starting") {
      if (!(await this.tasks.requestPreviewStart(taskId))) return { text: "The user declined starting the preview." };
      const fallback = new URL(this.baseUrl());
      await (restart ? this.previews.restartForAgent(taskId, fallback) : this.previews.startForAgent(taskId, fallback));
    }
    const done = await this.previews.settled(taskId);
    if (done.status === "running") return { text: "The preview is running. Take screenshots with screenshot_preview; the user can open it from the Preview tab." };
    const log = (await this.previews.logs(taskId)).trim().split("\n").slice(-30).join("\n");
    throw new UserError(`The preview didn't start: ${done.error ?? done.status}.${log ? `\nLast lines of its log:\n${log}` : ""}`);
  }

  private async previewExec(taskId: string, body: Record<string, unknown>) {
    if (typeof body.command !== "string" || !body.command.trim()) throw new UserError("command is required: the shell command to run in the service");
    const service = typeof body.service === "string" && body.service ? body.service : undefined;
    if ((await this.previews.get(taskId)).status !== "running") throw new UserError(NOT_RUNNING);
    const job = await this.previews.exec(taskId, service, body.command);
    return { text: describeJob(await this.previews.waitFor(taskId, job.id, waitMs(body))) };
  }

  private async runTests(taskId: string, body: Record<string, unknown>) {
    const job = await this.previews.runTests(taskId);
    return { text: describeJob(await this.previews.waitFor(taskId, job.id, waitMs(body))) + "\nThe user sees the result in the chat." };
  }

  private async previewJob(taskId: string, body: Record<string, unknown>) {
    const id = typeof body.id === "string" && body.id ? body.id : undefined;
    const job = await this.previews.job(taskId, id);
    if (!job) throw new UserError(id ? `No job ${id} in this task. ATAC keeps the last 20 jobs until it restarts.` : "This task has no jobs yet. Start one with preview_exec or run_tests.");
    if (body.cancel === true) this.previews.cancelJob(taskId, job.id);
    return { text: describeJob(await this.previews.waitFor(taskId, job.id, body.cancel === true ? 15_000 : waitMs(body))) };
  }

  private async requestSecrets(taskId: string, body: Record<string, unknown>) {
    const raw = Array.isArray(body.secrets) ? body.secrets : [];
    if (!raw.length || raw.length > 20) throw new UserError("secrets must list 1 to 20 secrets, each with a name");
    const projectId = this.tasks.getTask(taskId).projectId;
    const existing = new Set(this.secrets.list(projectId).map((x) => x.name));
    const items = new Map<string, SecretRequestItem>();
    for (const entry of raw) {
      const e = (typeof entry === "string" ? { name: entry } : (entry ?? {})) as Record<string, unknown>;
      const name = secretName(e.name);
      const description = typeof e.description === "string" && e.description.trim() ? e.description.trim().slice(0, 300) : undefined;
      items.set(name, { name, ...(description ? { description } : {}), saved: existing.has(name) });
    }
    const provided = await this.tasks.requestSecrets(taskId, caption(body.reason), [...items.values()]);
    if (!provided) return { text: "The user declined to enter the secrets. Don't ask for them in the chat; go on without them, or tell the user what won't work." };
    const kept = [...items.values()].filter((x) => x.saved && !provided.includes(x.name)).map((x) => x.name);
    const skipped = [...items.values()].filter((x) => !x.saved && !provided.includes(x.name)).map((x) => x.name);
    const running = (await this.previews.get(taskId)).status === "running";
    return {
      text: [
        provided.length ? `The user saved ${provided.join(", ")}.` : "The user saved no new values.",
        kept.length ? `${kept.join(", ")} kept the value already saved.` : "",
        skipped.length ? `They left ${skipped.join(", ")} empty, so the preview won't have them.` : "",
        "You never see the values. ATAC passes the project's secrets to every docker compose command it runs for the preview, so ${NAME} in the Compose file and build args works, and sets them in every service's environment.",
        running ? "The preview is still running with its old environment. Restart it with restart_preview." : "",
      ]
        .filter(Boolean)
        .join(" "),
    };
  }

  private async previewLogs(taskId: string, body: Record<string, unknown>) {
    const services = this.previews.services(taskId);
    if (!services) throw new UserError("This task's preview hasn't been started yet, so it has no logs. Start it with start_preview.");
    const service = typeof body.service === "string" && body.service ? body.service : undefined;
    if (service && !services.includes(service)) throw new UserError(`service must be one of ${services.join(", ")}`);
    const log = await this.previews.logs(taskId, { service, tail: clamp(body.lines, 1, 2000, 200) });
    return { text: log.trim() ? (log.length > MAX_TEXT ? `(cut to the last ${MAX_TEXT} characters)\n${log.slice(-MAX_TEXT)}` : log) : "The preview has no logs yet." };
  }

  private async fetchPreview(taskId: string, body: Record<string, unknown>) {
    const path = previewPath(body.path);
    const method = typeof body.method === "string" && body.method ? body.method.toUpperCase() : "GET";
    if (!/^[A-Z]{3,10}$/.test(method)) throw new UserError("method must be an HTTP method, such as GET or POST");
    const headers: Record<string, string> = {};
    if (body.headers && typeof body.headers === "object")
      for (const [k, v] of Object.entries(body.headers as Record<string, unknown>)) if (typeof v === "string") headers[k] = v;
    const sent = typeof body.body === "string" && !["GET", "HEAD"].includes(method) ? body.body : undefined;
    if (!this.previews.signedIn(taskId)) throw new UserError(NOT_RUNNING);
    const { url, res, redact } = await this.previews.fetchAsUser(taskId, { method, path, headers, body: sent });
    const type = res.headers.get("content-type") ?? "";
    const textual = !type || /^text\/|json|xml|javascript|css|x-www-form-urlencoded/i.test(type);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let text = textual ? redact(new TextDecoder().decode(bytes)) : `(${bytes.length} bytes of ${type})`;
    if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n(cut after ${MAX_TEXT} of ${text.length} characters)`;
    const shown = [...res.headers].filter(([k]) => k !== "set-cookie").map(([k, v]) => `${k}: ${redact(v)}`);
    const cookies = res.headers.getSetCookie().map((c) => `set-cookie: ${redact(c)}`);
    return { text: `${method} ${url}\nHTTP ${res.status} ${res.statusText}\n${[...shown, ...cookies].join("\n")}\n\n${text}` };
  }

  private async screenshot(taskId: string, worktree: string, body: Record<string, unknown>) {
    const path = previewPath(body.path);
    const target = this.previews.internalTarget(taskId);
    const signedIn = this.previews.signedIn(taskId);
    if (!target || !signedIn) throw new UserError(NOT_RUNNING);
    const width = clamp(body.width, 320, 2560, 1280);
    const height = clamp(body.height, 320, 4000, 800);
    const viaPublic = body.public === true;
    const publicUrl = new URL(path, signedIn.url).href;
    const shot = await captureScreenshot(
      viaPublic
        ? { local: publicUrl, container: { network: "host", url: publicUrl }, width, height, cookie: signedIn.cookie }
        : { local: target.local + path, container: target.container && { network: target.container.network, url: target.container.url + path }, width, height },
    );
    const slug = path.replace(/[?#].*$/, "").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "") || "home";
    const saved = await saveUpload(worktree, `screenshot-${slug}-${width}x${height}.png`, shot.png, "image/png");
    const shared = body.share !== false;
    if (shared) this.tasks.media(taskId, { source: "screenshot", caption: caption(body.caption) ?? `${path} at ${width}×${height}`, attachments: [attachment(saved)] });
    const section = (title: string, lines: string[]) => (lines.length ? `\n\n${title}:\n${lines.map((l) => `- ${l}`).join("\n")}` : "");
    return {
      image: { data: Buffer.from(shot.png).toString("base64"), mimeType: "image/png" },
      text:
        `Screenshot of ${path} at ${width}x${height}, saved to ${saved.path}.${shared ? " The user sees it in the chat." : ""}` +
        (shot.console.length || shot.failedRequests.length
          ? section("Console errors and warnings", shot.console) + section("Failed or blocked requests", shot.failedRequests)
          : " No console errors and no failed requests."),
    };
  }

  private async share(taskId: string, worktree: string, body: Record<string, unknown>) {
    if (typeof body.path !== "string" || !body.path) throw new UserError("path is required");
    const file = await worktreeFile(worktree, body.path);
    if (file.size > MAX_UPLOAD_BYTES) throw new UserError("Files over 25 MB can't be shared");
    const saved = await saveUpload(worktree, file.path, await readFile(file.abs), Bun.file(file.abs).type.split(";")[0]!.trim() || "application/octet-stream");
    this.tasks.media(taskId, { source: "file", caption: caption(body.caption), attachments: [attachment(saved)] });
    return { text: `Shared ${file.path} with the user in the chat.` };
  }
}

const attachment = (u: { name: string; relPath: string; type: string; size: number }): PromptAttachment => ({
  name: u.name,
  relPath: u.relPath,
  type: u.type,
  size: u.size,
});
