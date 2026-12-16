import type { FolderListing, GitHubRepo, GitHubState } from "@atac/shared";
import { ArrowUp, Download, Folder, FolderGit2, FolderOpen, Lock, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import type { AppData } from "./App.tsx";
import { Alert, Button, Dialog, errorMessage, IconButton, Input, SegmentedControl, Select } from "./components/index.ts";
import { openSettings } from "./Settings.tsx";

type Source = "folder" | "clone" | "new";

export function AddProjectDialog({ app, onClose }: { app: AppData; onClose(projectId?: string): void }) {
  return (
    <Dialog label="Add project" onClose={() => onClose()} className="sm:h-auto sm:max-h-[min(640px,calc(100vh-3rem))] sm:max-w-xl">
      <header className="flex h-14 shrink-0 items-center border-b border-border px-5">
        <h2 className="mr-auto text-sm font-semibold">Add project</h2>
        <IconButton icon={X} label="Close" size="sm" onClick={() => onClose()} className="-mr-2" />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <AddProject app={app} onDone={onClose} />
      </div>
    </Dialog>
  );
}

export function AddProject({ app, onDone }: { app: AppData; onDone(projectId: string): void }) {
  const [source, setSource] = useState<Source>("folder");
  const [github, setGitHub] = useState<GitHubState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.github().then(setGitHub, () => {});
  }, []);

  async function run(fn: () => Promise<{ id: string }>) {
    setBusy(true);
    setError("");
    try {
      const project = await fn();
      await app.reload();
      onDone(project.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <SegmentedControl<Source>
        value={source}
        onChange={(s) => (setSource(s), setError(""))}
        segments={[
          { value: "folder", label: "Open folder", icon: FolderOpen },
          { value: "clone", label: "Clone", icon: Download },
          { value: "new", label: "New", icon: Plus },
        ]}
      />
      {source === "folder" && <FolderPicker busy={busy} run={run} setError={setError} />}
      {source === "clone" && <ClonePicker busy={busy} run={run} github={github} />}
      {source === "new" && <NewProject busy={busy} run={run} github={github} />}
      <Alert>{error}</Alert>
      {source !== "folder" && <ProjectsRoot />}
    </div>
  );
}

type Run = (fn: () => Promise<{ id: string }>) => Promise<void>;

function FolderPicker({ busy, run, setError }: { busy: boolean; run: Run; setError(e: string): void }) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [needsGit, setNeedsGit] = useState(false);

  const open = (path?: string) => {
    setNeedsGit(false);
    setError("");
    api.browseFolders(path).then(setListing, (e) => setError(errorMessage(e)));
  };
  useEffect(() => open(), []);

  if (!listing) return null;
  const name = listing.path.split("/").filter(Boolean).at(-1) ?? listing.path;
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="flex h-10 items-center gap-1 border-b border-border bg-surface pr-3 pl-1">
          <IconButton icon={ArrowUp} label="Up one folder" size="sm" disabled={!listing.parent} onClick={() => open(listing.parent!)} />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={listing.path}>
            {listing.path}
          </span>
        </div>
        <ul className="max-h-64 overflow-y-auto py-1">
          {listing.entries.length === 0 && <li className="px-3 py-2 text-sm text-muted">No folders here.</li>}
          {listing.entries.map((e) => (
            <li key={e.path}>
              <button onClick={() => open(e.path)} className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors hover:bg-hover">
                {e.repo ? <FolderGit2 className="size-4 shrink-0 text-muted" /> : <Folder className="size-4 shrink-0 text-subtle" />}
                <span className="truncate">{e.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {needsGit ? (
        <div className="space-y-3">
          <Alert tone="warning">{name} isn't a git repository. ATAC needs git to keep each task's changes separate.</Alert>
          <Button variant="primary" disabled={busy} onClick={() => run(() => api.addProject(listing.path, true))}>
            Initialize git and add
          </Button>
        </div>
      ) : (
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => (listing.repo ? run(() => api.addProject(listing.path)) : setNeedsGit(true))}
          className="max-w-full"
        >
          <span className="truncate">Add {name}</span>
        </Button>
      )}
    </div>
  );
}

function ClonePicker({ busy, run, github }: { busy: boolean; run: Run; github: GitHubState | null }) {
  const [url, setUrl] = useState("");
  const [repos, setRepos] = useState<GitHubRepo[] | null>(null);
  const [filter, setFilter] = useState("");
  const [cloning, setCloning] = useState("");

  useEffect(() => {
    if (github?.connected) api.githubRepos().then(setRepos, () => setRepos([]));
  }, [github?.connected]);

  const clone = (source: string) => {
    setCloning(source);
    void run(() => api.cloneProject(source)).finally(() => setCloning(""));
  };
  const shown = (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 50);

  return (
    <div className="space-y-4">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          clone(url.trim());
        }}
      >
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/you/app" aria-label="Repository URL" autoFocus />
        <Button type="submit" variant="primary" disabled={busy || !url.trim()}>
          {busy && cloning === url.trim() ? "Cloning…" : "Clone"}
        </Button>
      </form>

      {github?.connected ? (
        <div className="space-y-2">
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Search ${github.login ? `${github.login}'s` : "your"} repositories`} aria-label="Search repositories" />
          <ul className="max-h-64 overflow-y-auto rounded-lg border border-border py-1">
            {!repos && <li className="px-3 py-2 text-sm text-muted">Loading…</li>}
            {repos && shown.length === 0 && <li className="px-3 py-2 text-sm text-muted">No repositories match.</li>}
            {shown.map((r) => (
              <li key={r.fullName}>
                <button
                  disabled={busy}
                  onClick={() => clone(r.cloneUrl)}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-hover disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm">
                      <span className="truncate">{r.fullName}</span>
                      {r.private && <Lock className="size-3 shrink-0 text-subtle" />}
                    </span>
                    {r.description && <span className="block truncate text-xs text-muted">{r.description}</span>}
                  </span>
                  {cloning === r.cloneUrl && <span className="text-xs text-muted">Cloning…</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        github && (
          <p className="text-sm text-muted">
            <button className="text-fg underline underline-offset-2" onClick={() => openSettings("git")}>
              Connect GitHub
            </button>{" "}
            to pick from your repositories and clone private ones.
          </p>
        )
      )}
    </div>
  );
}

function NewProject({ busy, run, github }: { busy: boolean; run: Run; github: GitHubState | null }) {
  const [name, setName] = useState("");
  const [publish, setPublish] = useState<"none" | "private" | "public">("none");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.newProject(name.trim(), publish === "none" ? null : publish));
      }}
    >
      <p className="text-sm text-muted">An empty repository with one commit. Ask the first thread to set it up, such as "Create a Laravel app here".</p>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-app" aria-label="Project name" autoFocus />
      <div className="flex flex-wrap items-center gap-2">
        {github?.connected && (
          <Select
            aria-label="On GitHub"
            value={publish}
            onChange={(e) => setPublish(e.target.value as typeof publish)}
            options={[
              { value: "none", label: "Only on this server" },
              { value: "private", label: "Also a private GitHub repo" },
              { value: "public", label: "Also a public GitHub repo" },
            ]}
          />
        )}
        <Button type="submit" variant="primary" disabled={busy || !name.trim()} className="ml-auto">
          {busy ? "Creating…" : "Create project"}
        </Button>
      </div>
    </form>
  );
}

function ProjectsRoot() {
  const [root, setRoot] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.projectsRoot().then((r) => setRoot(r.path), () => {});
  }, []);
  if (!root) return null;
  if (editing !== null)
    return (
      <form
        className="space-y-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            setRoot((await api.setProjectsRoot(editing)).path);
            setEditing(null);
            setError("");
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <div className="flex gap-2">
          <Input value={editing} onChange={(e) => setEditing(e.target.value)} aria-label="Projects folder" className="font-mono" autoFocus />
          <Button type="submit" size="sm" variant="outline" className="h-9">
            Save
          </Button>
        </div>
        <Alert>{error}</Alert>
      </form>
    );
  return (
    <p className="flex min-w-0 items-center gap-1 text-xs text-muted">
      <span className="shrink-0">Goes in</span>
      <span className="truncate font-mono">{root}</span>
      <button className="shrink-0 text-fg underline-offset-2 hover:underline" onClick={() => setEditing(root)}>
        Change
      </button>
    </p>
  );
}
