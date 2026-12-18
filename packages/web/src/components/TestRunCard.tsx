import type { TaskEvent } from "@atac/shared";
import { ChevronRight, CircleAlert, CircleCheck, CircleX } from "lucide-react";
import { useState } from "react";
import { Loader } from "./Loader.tsx";

export type TestRun = Omit<Extract<TaskEvent, { type: "test_run" }>, "type" | "seq">;

/** Folds each run's start and end events into one run, oldest first. */
export function testRuns(events: TaskEvent[]): TestRun[] {
  const runs = new Map<string, TestRun>();
  for (const e of events) if (e.type === "test_run") runs.set(e.runId, { ...runs.get(e.runId), ...e });
  return [...runs.values()];
}

const duration = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

export function TestRunCard({ run }: { run: TestRun }) {
  const failed = run.status === "failed" || run.status === "error";
  const [open, setOpen] = useState(false);
  const title = { running: "Running the tests", passed: "Tests passed", failed: "Tests failed", error: "Couldn't run the tests" }[run.status];
  const Icon = { running: null, passed: CircleCheck, failed: CircleX, error: CircleAlert }[run.status];
  const meta = [
    run.isolated ? "in a throwaway copy" : "in the preview",
    run.exitCode !== undefined && run.status === "failed" ? `exit code ${run.exitCode}` : "",
    run.durationMs !== undefined ? duration(run.durationMs) : "",
  ].filter(Boolean);
  return (
    <div className={`rounded-xl border ${failed ? "border-danger/30 bg-danger/5" : "border-border bg-surface"}`}>
      <button
        type="button"
        disabled={!run.output}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group flex w-full items-start gap-2.5 px-4 py-3 text-left disabled:cursor-default"
      >
        {Icon ? <Icon className={`mt-0.5 size-4 shrink-0 ${failed ? "text-danger" : "text-subtle"}`} /> : <Loader className="mt-0.5 size-4 shrink-0 text-subtle" />}
        <span className="min-w-0 flex-1">
          <span className={`block text-sm font-medium ${failed ? "text-danger" : ""}`}>{title}</span>
          <span className="block truncate font-mono text-xs text-subtle" title={run.command}>
            {run.command}
          </span>
          <span className="block text-xs text-subtle">{meta.join(" · ")}</span>
        </span>
        {run.output && <ChevronRight className={`mt-0.5 size-4 shrink-0 text-subtle transition ${open ? "rotate-90" : ""}`} />}
      </button>
      {open && run.output && (
        <pre className="max-h-96 overflow-auto border-t border-border px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap text-muted">{run.output}</pre>
      )}
    </div>
  );
}
