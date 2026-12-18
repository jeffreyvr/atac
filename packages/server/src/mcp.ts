#!/usr/bin/env bun

export {};

const url = process.env.ATAC_TOOLS_URL;
const token = process.env.ATAC_TOOLS_TOKEN;

const tools = [
  {
    name: "screenshot_preview",
    description:
      "Take a screenshot of this task's running preview (the app started with Docker Compose) and get the image back. " +
      "Use it to check UI changes. The result lists the page's console errors and warnings, and its failed or blocked requests, such as missing assets. By default the user sees the screenshot in the chat; pass share: false for intermediate checks.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path and query to open, such as / or /login?next=/admin. Defaults to /." },
        width: { type: "number", description: "Viewport width in CSS pixels, 320 to 2560. Defaults to 1280; use 390 for a phone." },
        height: { type: "number", description: "Viewport height in CSS pixels, 320 to 4000. Defaults to 800." },
        caption: { type: "string", description: "A short note shown with the screenshot in the chat." },
        share: { type: "boolean", description: "Show the screenshot to the user in the chat. Defaults to true." },
        public: {
          type: "boolean",
          description:
            "Open the preview's public address through ATAC's proxy, signed in, as the user's browser does, instead of the app's port directly. " +
            "Use it to catch problems only the public address shows, such as http:// assets blocked on an https page. Defaults to false.",
        },
      },
    },
  },
  {
    name: "preview_logs",
    description:
      "Read this task's preview logs. They start with ATAC's log of the last start, which has the docker compose commands and their output, followed by the containers' logs with timestamps. " +
      "Secret values show as [NAME]. Use it when the preview fails to start, a page errors, or the app misbehaves.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Only this Compose service's container logs. Defaults to all services." },
        lines: { type: "number", description: "Container log lines per service, 1 to 2000. Defaults to 200." },
      },
    },
  },
  {
    name: "fetch_preview",
    description:
      "Send an HTTP request to this task's running preview and get the response's status, headers and body. " +
      "The request goes through ATAC's proxy to the preview's public address, signed in, as the user's browser would send it, so the app sees the same Host and X-Forwarded-* headers. Redirects aren't followed. Secret values in the response show as [NAME]. " +
      "Use it to check routes, APIs, redirects and the URLs a page links to; use screenshot_preview to see how it looks.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path and query, such as /api/health. Defaults to /." },
        method: { type: "string", description: "The HTTP method. Defaults to GET." },
        headers: { type: "object", additionalProperties: { type: "string" }, description: "Request headers, such as accept or cookie for the app's own session." },
        body: { type: "string", description: "The request body, for methods other than GET and HEAD." },
      },
    },
  },
  {
    name: "preview_exec",
    description:
      "Run a shell command in a service of this task's running preview, as `docker compose exec` does, such as `php artisan migrate`, `npm test` or `python manage.py shell -c '...'`. " +
      "The command runs with the service's environment, including the project's secrets and ATAC_PREVIEW_URL, and sees the preview's database and files. " +
      "The call waits up to `wait` seconds and returns the exit code and output. A longer command keeps running with no time limit: the result gives its job id, and preview_job waits for it. Secret values in the output show as [NAME]. " +
      "Use it instead of calling docker yourself. For the project's test suite, prefer run_tests.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command, run with sh -c in the service's working directory." },
        service: { type: "string", description: "The Compose service to run it in. Defaults to the preview's service." },
        wait: { type: "number", description: "Seconds to wait for the command to finish, 0 to 3600. Defaults to 120. Use less if your client limits how long a tool call may take." },
      },
      required: ["command"],
    },
  },
  {
    name: "run_tests",
    description:
      "Run the project's tests, the command in the x-atac.test block of the preview's Compose file. " +
      "By default ATAC starts a throwaway copy of the app with its own empty database and volumes, runs the preview's setup and then the tests in it, and deletes it afterwards, so the tests never touch the preview's data. " +
      "With isolated: false in x-atac.test, they run in the running preview instead. The user sees the result in the chat and on the Review tab. " +
      "The call waits up to `wait` seconds; a longer run keeps going, and preview_job waits for it. If the project has no x-atac.test block, add one, or ask the user to.",
    inputSchema: {
      type: "object",
      properties: {
        wait: { type: "number", description: "Seconds to wait for the run to finish, 0 to 3600. Defaults to 120." },
      },
    },
  },
  {
    name: "preview_job",
    description:
      "Wait for a job that preview_exec or run_tests started, and get its exit code and output so far. Without an id, it picks the latest job. With cancel: true, it stops the job.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The job id from preview_exec or run_tests. Defaults to the latest job." },
        wait: { type: "number", description: "Seconds to wait for the job to finish, 0 to 3600. Defaults to 120." },
        cancel: { type: "boolean", description: "Stop the job." },
      },
    },
  },
  {
    name: "start_preview",
    description:
      "Start this task's preview, the app ATAC runs with Docker Compose from the worktree, and wait until it is up (a first start can take minutes). " +
      "ATAC asks the user to approve. Use it when you need screenshot_preview and the preview isn't running. A preview builds from the worktree when it starts, so use restart_preview to see later changes that need a rebuild.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "restart_preview",
    description:
      "Stop this task's preview and start it again, then wait until it is up. This rebuilds its images and re-reads the Compose file and the project's secrets. " +
      "ATAC asks the user to approve, unless they allowed previews for this task. Use it after changing the Compose file, a Dockerfile, dependencies or secrets.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "share_file",
    description:
      "Show the user a file from the worktree in the chat, such as an image you generated or a screenshot from a test run. " +
      "Images are shown inline; other files as a download.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file, relative to the worktree or absolute." },
        caption: { type: "string", description: "A short note shown with the file." },
      },
      required: ["path"],
    },
  },
  {
    name: "request_secrets",
    description:
      "Ask the user for secrets the preview needs, such as license keys or API tokens, in a form in the chat. The call waits for their answer. " +
      "The values never reach you, the chat, or the worktree: ATAC stores them for the project and gives them to the preview as environment variables, " +
      "in every docker compose command (for ${NAME} interpolation and build args) and in every service. Use it instead of asking the user to paste secrets or write them to a file. " +
      "Don't use it for values you can make up, such as local database passwords.",
    inputSchema: {
      type: "object",
      properties: {
        secrets: {
          type: "array",
          description: "The secrets to ask for, 1 to 20.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "The environment variable name, such as STRIPE_SECRET_KEY." },
              description: { type: "string", description: "What it is and where the user finds it, shown under the field." },
            },
            required: ["name"],
          },
        },
        reason: { type: "string", description: "A short note on what the preview needs them for, shown above the form." },
      },
      required: ["secrets"],
    },
  },
  {
    name: "push_branch",
    description:
      "Push this task to the project's origin remote as one commit with your message, replacing what an earlier push put on the branch there. ATAC commits your changes first. Use it when the user asks to push.",
    inputSchema: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "The commit message for all the changes on the branch: a summary line under 72 characters in the imperative mood, a blank line, then what changed and why.",
        },
      },
      required: ["message"],
    },
  },
  {
    name: "open_pull_request",
    description:
      "Push this task as one commit and open a GitHub pull request into the base branch, or return the one already open. The title and description are the commit's message too. The user sees its link in the chat. Use it when the user asks for a pull request.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The pull request's title: a summary of the whole task under 72 characters, in the imperative mood." },
        body: { type: "string", description: "The pull request's description, in Markdown: what changed and why." },
      },
      required: ["title"],
    },
  },
  {
    name: "merge_into_base",
    description:
      "Ask the user to merge this task into the base branch as one commit with your message. The call waits for their answer. When they approve, ATAC merges after your turn ends and either closes the task or, if they choose to keep going, keeps it open with the branch restarted from the base branch. Use it when the user asks to merge.",
    inputSchema: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "The commit message for all the changes on the branch: a summary line under 72 characters in the imperative mood, a blank line, then what changed and why.",
        },
        push: { type: "boolean", description: "Also push the base branch to origin after merging. Defaults to false." },
      },
      required: ["message"],
    },
  },
];

const ROUTES: Record<string, string> = {
  screenshot_preview: "screenshot",
  start_preview: "start-preview",
  restart_preview: "restart-preview",
  share_file: "share",
  preview_logs: "preview-logs",
  fetch_preview: "fetch-preview",
  preview_exec: "preview-exec",
  run_tests: "run-tests",
  preview_job: "preview-job",
  request_secrets: "request-secrets",
  push_branch: "push",
  open_pull_request: "pull-request",
  merge_into_base: "merge",
};

type Call = { content: unknown[]; isError?: boolean };

async function call(name: string, args: Record<string, unknown>): Promise<Call> {
  const route = ROUTES[name];
  if (!route) return { content: [{ type: "text", text: `Unknown tool ${name}` }], isError: true };
  if (!url || !token) return { content: [{ type: "text", text: "ATAC_TOOLS_URL and ATAC_TOOLS_TOKEN are not set" }], isError: true };
  try {
    const res = await fetch(`${url}/agent-tools/${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(args ?? {}),
      // Some tools wait for the user to answer in the chat, which can take far longer than Bun's 5 minute idle timeout.
      timeout: false,
    });
    const data = (await res.json()) as { error?: string; text?: string; image?: { data: string; mimeType: string } };
    if (!res.ok) return { content: [{ type: "text", text: data.error ?? `ATAC answered ${res.status}` }], isError: true };
    const content: unknown[] = [];
    if (data.image) content.push({ type: "image", data: data.image.data, mimeType: data.image.mimeType });
    content.push({ type: "text", text: data.text ?? "Done" });
    return { content };
  } catch (e) {
    return { content: [{ type: "text", text: `Could not reach ATAC: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }
}

type Message = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: any };

const send = (msg: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

async function handle(msg: Message) {
  if (msg.id === undefined || !msg.method) return; // Notifications and responses need no answer.
  const { id, method, params } = msg;
  switch (method) {
    case "initialize":
      return send({
        id,
        result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "atac", version: "0.1.0" } },
      });
    case "ping":
      return send({ id, result: {} });
    case "tools/list":
      return send({ id, result: { tools } });
    case "tools/call":
      return send({ id, result: await call(String(params?.name), params?.arguments ?? {}) });
    default:
      return send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let buffer = "";
const decoder = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      void handle(JSON.parse(line));
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error" } });
    }
  }
}
