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
      <label className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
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
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-subtle sm:text-sm"
        />
      </label>
      <ul role="listbox" aria-label="Threads" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-subtle">No threads match.</li>}
        {results.map((t, i) => {
          const project = app.projects.find((p) => p.id === t.projectId);
          return (
            <li key={t.id} role="option" aria-selected={i === selected}>
              <button
                onClick={() => open(t)}
                onMouseMove={() => setIndex(i)}
                className={`flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm ${i === selected ? "bg-hover text-fg" : "text-muted"}`}
              >
                <StatusDot status={t.status} />
                <span className={`min-w-0 flex-1 truncate ${t.archived ? "text-subtle" : ""}`}>{t.title}</span>
                {project && (
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-subtle">
                    <ProjectIcon project={project} size="sm" />
                    {project.name}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
