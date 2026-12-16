import { agent, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sessions = new Map<string, string>();

const config = (image: string, root: string) => `services:
  web:
    image: ${image}
    command: ["httpd", "-f", "-p", "8000", "-h", "${root}"]
    volumes: ["..:/app"]
x-atac:
  preview:
    service: web
    port: 8000
`;

const app = agent({ name: "setup" })
  .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: false } }))
  .onRequest("session/new", ({ params }) => {
    const sessionId = crypto.randomUUID();
    sessions.set(sessionId, params.cwd);
    return { sessionId };
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    const cwd = sessions.get(params.sessionId)!;
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const attempt = Number(text.match(/This is attempt (\d+)/)?.[1] ?? 1);
    mkdirSync(join(cwd, ".atac"), { recursive: true });
    writeFileSync(
      join(cwd, ".atac/compose.yaml"),
      attempt === 1 ? config("atac-test/does-not-exist:1", "/app/www") : attempt === 2 ? config("busybox", "/app/missing") : config("busybox", "/app/www"),
    );
    await client.notify("session/update", {
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Wrote config ${attempt}.` } },
    });
    return { stopReason: "end_turn" as const };
  })
  .onNotification("session/cancel", () => {});

const stdout = new WritableStream<Uint8Array>({ write: (c) => void process.stdout.write(c) });
await app.connect(ndJsonStream(stdout, Bun.stdin.stream())).closed;
