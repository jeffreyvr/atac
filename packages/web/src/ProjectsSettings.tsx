import { FolderPlus } from "lucide-react";
import { useState } from "react";
import { AddProjectDialog } from "./AddProject.tsx";
import type { AppData } from "./App.tsx";
import { Alert, Button, ProjectIcon } from "./components/index.ts";
import { DeleteArchivedButton, ProjectMenu } from "./ProjectMenu.tsx";

export function ProjectsSettings({ app }: { app: AppData }) {
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const archived = app.tasks.filter((t) => t.archived);
  const open = (id: string) => app.tasks.filter((t) => t.projectId === id && !t.archived && t.status !== "merged" && t.status !== "discarded").length;

  return (
    <div className="space-y-6">
      <Alert>{error}</Alert>
      {app.projects.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {app.projects.map((p) => (
            <li key={p.id} className="group/project flex items-center gap-3 py-2.5 pr-2 pl-3">
              <ProjectIcon project={p} size="lg" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{p.name}</div>
                <div className="truncate text-xs text-muted">
                  {open(p.id) ? `${open(p.id)} open · ` : ""}
                  <span className="font-mono">{p.path}</span>
                </div>
              </div>
              <ProjectMenu project={p} tasks={app.tasks} onChanged={app.reload} onError={setError} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="outline" icon={FolderPlus} onClick={() => setAdding(true)}>
          Add project
        </Button>
        {archived.length > 0 && <DeleteArchivedButton archived={archived} onError={setError} className="h-8 px-2" />}
      </div>
      {adding && <AddProjectDialog app={app} onClose={() => (setAdding(false), void app.reload())} />}
    </div>
  );
}
