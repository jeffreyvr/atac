import type { TerminalInfo, TerminalServerMessage } from "@atac/shared";
import type { Subprocess } from "bun";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { agentBinDirs } from "./agents.ts";
import { UserError } from "./errors.ts";

const SCROLLBACK_BYTES = 256 * 1024;
const MAX_PER_TASK = 20;

export type TerminalClient = { send(data: string | Uint8Array): unknown };

type Shell = {
  proc: Subprocess;
  terminal: Bun.Terminal;
  chunks: Uint8Array[];
  bytes: number;
};

type Term = {
  id: string;
  name: string;
  title: string | null;
  shell: Shell | null;
  /** Typed into the first shell, like a person running it. */
  command: string | null;
  clients: Set<TerminalClient>;
  unwatchedMs: number | null;
  unwatched?: Timer;
};

const clamp = (n: number, max: number) => Math.min(max, Math.max(1, Math.floor(Number(n) || 0))) || 1;
const control = (client: TerminalClient, msg: TerminalServerMessage) => client.send(JSON.stringify(msg));
/** OSC 0 (icon and title) or OSC 2 (title), ended by BEL or ST. */
const TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

export class TerminalManager {
  private tasks = new Map<string, Map<string, Term>>();

  constructor(private worktreeOf: (taskId: string) => string | null) {}

  list(taskId: string): TerminalInfo[] {
    return [...(this.tasks.get(taskId)?.values() ?? [])].map(info);
  }

  create(taskId: string, first = false, opts: { name?: string; command?: string; unwatchedMs?: number } = {}): TerminalInfo {
    if (!this.worktreeOf(taskId)) throw new UserError("This task is closed, so its terminal is gone");
    let terms = this.tasks.get(taskId);
    if (!terms) this.tasks.set(taskId, (terms = new Map()));
    const existing = terms.values().next().value;
    if (first && existing) return info(existing);
    if (terms.size >= MAX_PER_TASK) throw new UserError(`A task can have at most ${MAX_PER_TASK} terminals`);
    const names = new Set([...terms.values()].map((t) => t.name));
    let n = 1;
    while (names.has(`Terminal ${n}`)) n++;
    const term: Term = {
      id: randomBytes(6).toString("hex"),
      name: opts.name ?? `Terminal ${n}`,
      title: null,
      shell: null,
      command: opts.command ?? null,
      clients: new Set(),
      unwatchedMs: opts.unwatchedMs ?? null,
    };
    terms.set(term.id, term);
    this.watch(taskId, term);
    return info(term);
  }

  attach(taskId: string, termId: string, client: TerminalClient, cols: number, rows: number): void {
    const cwd = this.worktreeOf(taskId);
    if (!cwd) return void control(client, { type: "exit", reason: "closed", code: null });
    const term = this.tasks.get(taskId)?.get(termId);
    if (!term) return void control(client, { type: "exit", reason: "removed", code: null });
    const fresh = !term.shell;
    if (!term.shell) term.shell = this.spawn(term, cwd, clamp(cols, 1000), clamp(rows, 500));
    else term.shell.terminal.resize(clamp(cols, 1000), clamp(rows, 500));
    const shell = term.shell;
    term.clients.add(client);
    this.watch(taskId, term);
    control(client, { type: "attached", fresh, replay: shell.chunks.length > 0 });
    if (shell.chunks.length) client.send(concat(shell.chunks, shell.bytes));
  }

  detach(taskId: string, termId: string, client: TerminalClient) {
    const term = this.tasks.get(taskId)?.get(termId);
    if (!term) return;
    term.clients.delete(client);
    this.watch(taskId, term);
  }

  private watch(taskId: string, term: Term) {
    clearTimeout(term.unwatched);
    if (term.unwatchedMs === null || term.clients.size) return;
    term.unwatched = setTimeout(() => this.close(taskId, term.id), term.unwatchedMs);
    term.unwatched.unref?.();
  }

  input(taskId: string, termId: string, data: string | Uint8Array) {
    this.tasks.get(taskId)?.get(termId)?.shell?.terminal.write(data);
  }

  resize(taskId: string, termId: string, cols: number, rows: number) {
    this.tasks.get(taskId)?.get(termId)?.shell?.terminal.resize(clamp(cols, 1000), clamp(rows, 500));
  }

  close(taskId: string, termId: string) {
    const terms = this.tasks.get(taskId);
    const term = terms?.get(termId);
    if (!terms || !term) return;
    terms.delete(termId);
    end(term, "removed");
  }

  kill(taskId: string, reason: "closed" | "shutdown" = "closed") {
    const terms = this.tasks.get(taskId);
    if (!terms) return;
    this.tasks.delete(taskId);
    for (const term of terms.values()) end(term, reason);
  }

  shutdown() {
    for (const id of [...this.tasks.keys()]) this.kill(id, "shutdown");
  }

  private spawn(term: Term, cwd: string, cols: number, rows: number): Shell {
    const shell = process.env.SHELL || "bash";
    const session = { chunks: [], bytes: 0 } as unknown as Shell;
    const decoder = new TextDecoder();
    term.title = null;
    // Typed once the shell's startup output goes quiet, so its line editor is reading and echoes it only once.
    let typing: Timer | undefined;
    const typeCommand = () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        if (!term.command || term.shell !== session) return;
        session.terminal.write(`${term.command}\r`);
        term.command = null;
      }, 200);
    };
    session.terminal = new Bun.Terminal({
      cols,
      rows,
      name: "xterm-256color",
      data: (_, data) => {
        session.chunks.push(data);
        session.bytes += data.byteLength;
        while (session.bytes > SCROLLBACK_BYTES && session.chunks.length > 1) session.bytes -= session.chunks.shift()!.byteLength;
        if (data.includes(0x5d)) for (const m of decoder.decode(data).matchAll(TITLE)) term.title = m[1] || null;
        for (const c of term.clients) c.send(data);
        if (term.command) typeCommand();
      },
    });
    session.proc = Bun.spawn([shell, "-l"], {
      cwd,
      // A new session makes the PTY the shell's controlling terminal, which job control and Ctrl+C need.
      detached: true,
      env: shellEnv(),
      terminal: session.terminal,
    });
    void session.proc.exited.then((code) => {
      if (term.shell !== session) return;
      term.shell = null;
      session.terminal.close();
      for (const c of term.clients) control(c, { type: "exit", reason: "exited", code });
    });
    return session;
  }
}

const info = (t: Term): TerminalInfo => ({ id: t.id, name: t.name, title: t.title });

const GRACE_MS = 2000;

function end(term: Term, reason: "closed" | "removed" | "shutdown") {
  clearTimeout(term.unwatched);
  for (const c of term.clients) control(c, { type: "exit", reason, code: null });
  term.clients.clear();
  const shell = term.shell;
  term.shell = null;
  if (!shell) return;
  // The shell leads its own process group, so this hangs up its jobs too, like closing a terminal window.
  hangUp(shell.proc, "SIGHUP");
  // Closing the PTY first would let bash read EOF and exit without passing the hangup to its jobs.
  void shell.proc.exited.then(() => shell.terminal.close());
  endSession(shell.proc.pid, GRACE_MS);
}

function hangUp(proc: Subprocess, signal: NodeJS.Signals) {
  try {
    process.kill(-proc.pid, signal);
  } catch {
    proc.kill(signal);
  }
}

/**
 * The shell started a session, so everything it ran shares its session ID, even jobs in their own process groups and
 * processes left behind after the shell exits.
 */
export function endSession(sid: number, graceMs: number) {
  const signal = (sig: NodeJS.Signals) => {
    for (const pid of sessionMembers(sid))
      try {
        process.kill(pid, sig);
      } catch {}
  };
  setTimeout(() => {
    signal("SIGTERM");
    setTimeout(() => signal("SIGKILL"), graceMs).unref();
  }, graceMs).unref();
}

export function sessionMembers(sid: number): number[] {
  if (process.platform !== "linux") {
    const out = Bun.spawnSync(["pgrep", "-s", String(sid)], { stdout: "pipe", stderr: "ignore" }).stdout.toString();
    return out.split("\n").map(Number).filter((pid) => pid > 0 && pid !== process.pid);
  }
  const pids: number[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      // The command name in parentheses may hold spaces, so fields count from after its closing parenthesis.
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[3]) === sid) pids.push(Number(name));
    } catch {}
  }
  return pids;
}

function concat(chunks: Uint8Array[], bytes: number) {
  const out = new Uint8Array(bytes);
  let at = 0;
  for (const c of chunks) out.set(c, at), (at += c.byteLength);
  return out;
}

const shellEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ATAC_"))),
  PATH: [...new Set([...(process.env.PATH ?? "").split(":").filter(Boolean), ...agentBinDirs()])].join(":"),
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
});
