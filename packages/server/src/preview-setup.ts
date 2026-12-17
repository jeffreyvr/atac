import type { PreviewManager } from "./previews.ts";
import type { TaskManager } from "./tasks.ts";

export const SETUP_ATTEMPTS = 4;

const LOG_LINES = 80;

export const SETUP_TITLE = "Set up preview";
export const SETUP_LABEL = "ATAC asked the agent to set up previews for this project";

export const SETUP_PROMPT = `Make this project run as an ATAC preview, so that every task in it can start its own copy of the app with Docker Compose.

ATAC reads the first of these files in the repository that has an \`x-atac\` block: \`.atac/compose.yaml\`, \`compose.yaml\`, \`compose.yml\`, \`docker-compose.yaml\`, \`docker-compose.yml\`. The block looks like this:

\`\`\`yaml
x-atac:
  preview:
    service: web     # the service that serves the app over HTTP
    port: 8000       # the port it listens on inside the container
    setup: <command> # optional: runs once with \`sh -c\` inside \`service\` after the first start
    health: /        # optional: ATAC shows the preview once this path answers with a status below 500
\`\`\`

How ATAC runs it:

- It runs \`docker compose up -d --build\` in this task's checkout under its own project name, so each task gets separate containers and volumes.
- It removes every host port mapping and \`container_name\` from the file and publishes only \`port\` of \`service\`.
- It sets \`ATAC_PREVIEW_URL\` in \`service\` to the address the browser uses, such as \`http://abc123.localhost:7420\`. Point the app's base URL setting at it, so absolute URLs, redirects, and asset links work behind ATAC's proxy.
- The app must listen on 0.0.0.0 inside the container.

What to write:

- If the project already has a Compose file that runs the app, add the \`x-atac\` block to it and change as little else as you can.
- Otherwise create \`.atac/compose.yaml\`, plus a Dockerfile in \`.atac/\` if the stack needs one. Compose resolves paths relative to the file, so a file in \`.atac/\` uses \`context: ..\` and mounts \`..:/app\`.
- Run everything the app needs, such as its database, cache, or queue worker, as services in the same file, and connect the app to them by service name.
- A fresh checkout has no installed dependencies, build output, or env file. Install dependencies, build assets, create the env file from its example, and run migrations and seeders inside the containers, through \`setup\` or a service's command.
- Use development values for passwords and keys the app makes up itself, such as database passwords and app keys.
- When the app needs a real secret that only the user has, such as a license key for a private package registry or an API key, read it from an environment variable: \`\${NAME}\` in the Compose file (for build args too), or the variable itself inside the containers. Then call the atac tool request_secrets with those names. ATAC asks the user for the values in a form, stores them outside the worktree, and passes them to every \`docker compose\` command and to every service's environment. Never write real secrets into the repository, and never ask for them in the chat. If the user skips one, make the app start without it where you can.

When the config is ready, end your turn with a short summary of what you set up. ATAC then starts the preview itself. If it fails, ATAC sends you the error and the logs; fix the cause and end your turn again. If you start containers yourself to check your work, pass \`-p atac-check\` to every \`docker compose\` command and run \`docker compose -p atac-check down -v\` when you are done, so nothing is left running.`;

function retryPrompt(attempt: number, error: string, logs: string) {
  return `ATAC started the preview and it failed. This is attempt ${attempt} of ${SETUP_ATTEMPTS}.

Error: ${error}

Last lines of the preview logs:

\`\`\`text
${logs || "(no output)"}
\`\`\`

Fix the cause in the Compose config or the files it uses, then end your turn. ATAC will start the preview again.`;
}

export function watchPreviewSetup(tasks: TaskManager, previews: PreviewManager) {
  const checking = new Set<string>();

  async function check(taskId: string) {
    const state = tasks.previewSetup(taskId);
    if (!state) return;
    const finish = (message: string, tone: "success" | "warning") => {
      tasks.setPreviewSetup(taskId, null);
      tasks.note(taskId, message, tone);
    };

    const before = await previews.get(taskId);
    if (before.status === "unavailable") return finish(`ATAC can't check the preview: ${before.error}`, "warning");

    tasks.note(taskId, "Starting the preview to check the config.");
    let error: string;
    try {
      await previews.start(taskId, new URL(state.origin));
      const result = await previews.settled(taskId);
      if (result.status === "running")
        return finish(`The preview is running at ${result.url}. Merge this task so every task in the project can start a preview.`, "success");
      error = result.error ?? `The preview ended up ${result.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    if (state.attempt >= SETUP_ATTEMPTS)
      return finish(`The preview still fails after ${SETUP_ATTEMPTS} attempts. Its logs are on the Preview tab. Tell the agent what to change, or edit the config yourself.`, "warning");

    const attempt = state.attempt + 1;
    tasks.setPreviewSetup(taskId, { ...state, attempt });
    const logs = (await previews.logs(taskId)).trimEnd().split("\n").slice(-LOG_LINES).join("\n").slice(-8000);
    void tasks.prompt(taskId, retryPrompt(attempt, error, logs), `The preview failed, so ATAC sent the logs to the agent (attempt ${attempt} of ${SETUP_ATTEMPTS})`).catch(() => {});
  }

  tasks.subscribe({
    onTask() {},
    onEvent(taskId, event) {
      if (event.type !== "stop" || event.stopReason !== "end_turn" || checking.has(taskId)) return;
      checking.add(taskId);
      setTimeout(() => void check(taskId).finally(() => checking.delete(taskId)), 0);
    },
  });
}
