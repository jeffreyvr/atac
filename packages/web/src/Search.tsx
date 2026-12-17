import type { Task } from "@atac/shared";
import { Search as SearchIcon } from "lucide-react";
import { useState } from "react";
import type { AppData } from "./App.tsx";
import { Dialog, ProjectIcon, StatusDot } from "./components/index.ts";
import { navigate } from "./router.ts";

export function SearchDialog({ app, onClose }: { app: AppData; onClose(): void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const projectName = (t: Task) => app.projects.find((p) => p.id === t.projectId)?.name ?? "";
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = app.tasks
    .filter((t) => t.status !== "discarded")
    .filter((t) => words.every((w) => `${t.title} ${projectName(t)}`.toLowerCase().includes(w)))
    .slice(0, 20);
  const selected = Math.min(index, results.length - 1);

  function open(task: Task) {
    onClose();
    navigate(`/t/${task.id}`);
  }

  return (
    <Dialog label="Search threads" onClose={onClose} className="sm:h-auto sm:max-h-[60vh] sm:max-w-lg sm:self-start sm:mt-[12vh]">
      <label className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4 sm:h-12">
        <SearchIcon className="size-4 shrink-0 text-subtle" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setIndex(Math.max(0, Math.min(results.length - 1, selected + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter" && results[selected]) open(results[selected]);
          }}
          placeholder="Search threads…"
          aria-label="Search threads"
          enterKeyHint="go"
          className="min-w-0 flex-1 bg-transparent text-base outline-none [&::-webkit-search-cancel-button]:hidden placeholder:text-subtle sm:text-sm"
          type="search"
        />
        <button type="button" onClick={onClose} className="-mr-1 shrink-0 rounded-md px-1.5 py-1 text-sm text-muted active:text-fg sm:hidden">
          Cancel
        </button>
      </label>
      <ul role="listbox" aria-label="Threads" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-subtle">{words.length ? "No threads match." : "No threads yet."}</li>}
        {results.map((t, i) => {
          const project = app.projects.find((p) => p.id === t.projectId);
          return (
            <li key={t.id} role="option" aria-selected={i === selected}>
              <button
                onClick={() => open(t)}
                onMouseMove={() => setIndex(i)}
                className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2.5 text-left text-sm text-fg active:bg-hover sm:h-9 sm:gap-2.5 sm:py-0 ${i === selected ? "sm:bg-hover" : "sm:text-muted"}`}
              >
                <StatusDot status={t.status} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2.5">
                  <span className={`min-w-0 truncate sm:flex-1 ${t.archived ? "text-subtle" : ""}`}>{t.title}</span>
                  {project && (
                    <span className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs text-subtle">
                      <ProjectIcon project={project} size="sm" />
                      <span className="truncate">{project.name}</span>
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
