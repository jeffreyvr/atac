import type { TestRunStatus } from "@atac/shared";

/** The output a job keeps; a longer run keeps its last part, where failures show up. */
const OUTPUT_LIMIT = 1_000_000;
const JOBS_KEPT = 20;

export type Job = {
  id: string;
  kind: "exec" | "test";
  service: string;
  command: string;
  isolated: boolean;
  status: TestRunStatus;
  exitCode: number | null;
  output: string;
  startedAt: number;
  finishedAt: number | null;
  done: Promise<void>;
  cancel(): void;
};

/** What a job runs. It resolves to the exit code of the command that decides whether the job passed. */
export type Step = (append: (text: string) => void, track: (proc: Bun.Subprocess) => void) => Promise<number>;

export async function streamed(cmd: string[], cwd: string, env: Record<string, string>, append: (text: string) => void, track: (proc: Bun.Subprocess) => void): Promise<number> {
  const proc = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  track(proc);
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) append(decoder.decode(chunk, { stream: true }));
  };
  await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
  return proc.exited;
}

export class JobList {
  private jobs = new Map<string, Job[]>();

  start(taskId: string, info: Pick<Job, "kind" | "service" | "command" | "isolated">, run: Step, onEnd?: (job: Job) => void): Job {
    const procs = new Set<Bun.Subprocess>();
    let cancelled = false;
    const job: Job = {
      ...info,
      id: crypto.randomUUID().slice(0, 8),
      status: "running",
      exitCode: null,
      output: "",
      startedAt: Date.now(),
      finishedAt: null,
      done: Promise.resolve(),
      cancel() {
        cancelled = true;
        for (const p of procs) p.kill();
      },
    };
    const append = (text: string) => {
      job.output += text;
      if (job.output.length > OUTPUT_LIMIT) job.output = job.output.slice(-OUTPUT_LIMIT);
    };
    const track = (proc: Bun.Subprocess) => {
      procs.add(proc);
      if (cancelled) proc.kill();
      void proc.exited.then(() => procs.delete(proc));
    };
    job.done = run(append, track)
      .then(
        (code) => {
          job.exitCode = code;
          job.status = cancelled ? "error" : code === 0 ? "passed" : "failed";
          if (cancelled) append("\nCancelled.\n");
        },
        (e) => {
          job.status = "error";
          append(`\n${e instanceof Error ? e.message : String(e)}\n`);
        },
      )
      .finally(() => {
        job.finishedAt = Date.now();
        onEnd?.(job);
      });
    const list = [job, ...(this.jobs.get(taskId) ?? [])].slice(0, JOBS_KEPT);
    this.jobs.set(taskId, list);
    return job;
  }

  get(taskId: string, id?: string): Job | null {
    const list = this.jobs.get(taskId) ?? [];
    return (id ? list.find((j) => j.id === id) : list[0]) ?? null;
  }

  running(taskId: string, kind: Job["kind"]): Job | null {
    return this.jobs.get(taskId)?.find((j) => j.kind === kind && j.status === "running") ?? null;
  }

  async clear(taskId: string) {
    const list = this.jobs.get(taskId) ?? [];
    for (const j of list) j.cancel();
    await Promise.all(list.map((j) => j.done));
    this.jobs.delete(taskId);
  }
}
