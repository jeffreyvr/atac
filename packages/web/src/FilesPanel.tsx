import type { Task } from "@atac/shared";
import { ArrowLeft, Binary, ChevronRight, Ellipsis, File, FileCode, FilePlus, Pencil, Trash2, Folder, FolderOpen, FolderTree, RefreshCw, Save, Search, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { deletePath, listFiles, movePath, readFileContent, saveFileContent, type FileChange, type FileContent, type FileEntry, type SaveConflict } from "./api.ts";
import { Alert, Button, CodeEditor, errorMessage, IconButton, Input, Menu, MenuItem, MenuSeparator, Loader } from "./components/index.ts";
import { readLineParam, type Lines } from "./fileRef.ts";
import { navigate } from "./router.ts";

type FolderState = { entries: FileEntry[] } | { error: string } | "loading";

const readPath = () => new URLSearchParams(location.search).get("path") ?? "";
const readLine = () => readLineParam(new URLSearchParams(location.search).get("line"));

const lastPath = new Map<string, string>();

export function filesUrl(taskId: string) {
  const path = lastPath.get(taskId);
  return path ? `/t/${taskId}/files?path=${encodeURIComponent(path)}` : `/t/${taskId}/files`;
}

const LEAVE = "You have unsaved changes to this file. Leave and discard them?";

let onHistory: (() => boolean) | null = null;
addEventListener("popstate", (e) => {
  if (onHistory && !onHistory()) e.stopImmediatePropagation();
});

function useOpenPath(taskId: string, dirty: RefObject<boolean>): [string, Lines | undefined, (path: string) => void] {
  const [path, setPath] = useState(readPath);
  const [lines, setLines] = useState(readLine);
  const here = useRef(location.href);
  const pathNow = useRef(path);
  pathNow.current = path;
  useEffect(() => void lastPath.set(taskId, path), [taskId, path]);
  useEffect(() => {
    onHistory = () => {
      if (location.href === here.current) return true;
      const leavingFile = readPath() !== pathNow.current;
      if (dirty.current && leavingFile && !confirm(LEAVE)) {
        history.pushState(null, "", here.current);
        return false;
      }
      here.current = location.href;
      setPath(readPath());
      setLines(readLine());
      return true;
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    addEventListener("beforeunload", onUnload);
    return () => {
      onHistory = null;
      removeEventListener("beforeunload", onUnload);
    };
  }, [dirty]);
  const open = useCallback(
    (next: string) => {
      if (next === readPath()) return;
      if (dirty.current && !confirm(LEAVE)) return;
      dirty.current = false;
      navigate(next ? `/t/${taskId}/files?path=${encodeURIComponent(next)}` : `/t/${taskId}/files`, !next || !!readPath());
    },
    [taskId, dirty],
  );
  return [path, lines, open];
}

const saveKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘S" : "Ctrl+S";

const changeLabels: Record<FileChange, string> = { A: "Added", M: "Modified", R: "Renamed" };
const changeColors: Record<FileChange, string> = { A: "text-success", M: "text-muted", R: "text-muted" };

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function FilesPanel({ task, onFind, findShortcut }: { task: Task; onFind(): void; findShortcut?: string }) {
  const dirty = useRef(false);
  const [openPath, lines, open] = useOpenPath(task.id, dirty);
  const setDirty = useCallback((d: boolean) => void (dirty.current = d), []);
  const [folders, setFolders] = useState<Map<string, FolderState>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ancestors(readPath())));
  const expandedNow = useRef(expanded);
  expandedNow.current = expanded;

  const load = useCallback(
    (dir: string) => {
      setFolders((m) => (m.has(dir) ? m : new Map(m).set(dir, "loading")));
      listFiles(task.id, dir).then(
        (r) => setFolders((m) => new Map(m).set(dir, { entries: r.entries })),
        (e) => setFolders((m) => new Map(m).set(dir, { error: errorMessage(e) })),
      );
    },
    [task.id],
  );

  const [treeTick, setTreeTick] = useState(0);
  const [creating, setCreating] = useState(false);
  const [fileTick, setFileTick] = useState(0);
  useEffect(() => {
    for (const dir of ["", ...expandedNow.current]) load(dir);
  }, [load, task.updatedAt, treeTick]);

  useEffect(() => {
    const dirs = ancestors(openPath).filter((d) => !expandedNow.current.has(d));
    if (!dirs.length) return;
    setExpanded((s) => new Set([...s, ...dirs]));
    for (const d of dirs) load(d);
  }, [openPath, load]);

  const [renaming, setRenaming] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const holdsOpen = (path: string) => !!openPath && (openPath === path || openPath.startsWith(`${path}/`));

  async function act(path: string, run: () => Promise<string | null>) {
    if (holdsOpen(path) && dirty.current && !confirm(LEAVE)) return;
    setActionError("");
    try {
      const moved = await run();
      setExpanded((s) => new Set([...s].filter((d) => d !== path && !d.startsWith(`${path}/`)).concat(moved ? ancestors(moved) : [])));
      if (holdsOpen(path)) {
        dirty.current = false;
        open(moved ? moved + openPath.slice(path.length) : "");
      }
      setTreeTick((t) => t + 1);
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  const remove = (path: string) => act(path, async () => (await deletePath(task.id, path), null));
  const rename = (path: string, to: string) =>
    act(path, async () => {
      const r = await movePath(task.id, path, to);
      setRenaming(null);
      return r.path;
    });

  const toggle = (dir: string) => {
    const next = new Set(expanded);
    if (next.has(dir)) next.delete(dir);
    else {
      next.add(dir);
      load(dir);
    }
    setExpanded(next);
  };

  return (
    <div className="flex min-h-0 flex-1">
      <aside className={`min-h-0 w-full flex-col md:flex md:w-72 md:shrink-0 lg:w-80 ${openPath ? "hidden" : "flex"}`}>
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-subtle">{task.branch}</span>
          <IconButton icon={Search} label={findShortcut ? `Find a file (${findShortcut})` : "Find a file"} size="sm" onClick={onFind} />
          <IconButton icon={FilePlus} label="New file" size="sm" onClick={() => setCreating((c) => !c)} />
          <IconButton
            icon={RefreshCw}
            label="Refresh"
            size="sm"
            onClick={() => {
              setTreeTick((t) => t + 1);
              setFileTick((t) => t + 1);
            }}
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-border md:border-r">
        {creating && (
          <NewFile
            taskId={task.id}
            folder={ancestors(openPath).at(-1) ?? ""}
            onCancel={() => setCreating(false)}
            onCreated={(path) => {
              setCreating(false);
              setExpanded((s) => new Set([...s, ...ancestors(path)]));
              setTreeTick((t) => t + 1);
              open(path);
            }}
          />
        )}
        {actionError && (
          <div className="px-3 pb-2">
            <Alert>{actionError}</Alert>
          </div>
        )}
        <nav aria-label="Files" className="safe-bottom min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          <Tree
            dir=""
            depth={0}
            folders={folders}
            expanded={expanded}
            openPath={openPath}
            onToggle={toggle}
            onOpen={open}
            renaming={renaming}
            onStartRename={(p) => {
              setActionError("");
              setRenaming(p);
            }}
            onRename={rename}
            onCancelRename={() => setRenaming(null)}
            onDelete={remove}
          />
        </nav>
        </div>
      </aside>
      <main className={`min-h-0 min-w-0 flex-1 flex-col md:flex ${openPath ? "flex" : "hidden"}`}>
        {openPath ? (
          <Editor
            key={openPath}
            task={task}
            path={openPath}
            lines={lines}
            refresh={`${task.updatedAt}:${fileTick}`}
            onBack={() => open("")}
            onDirty={setDirty}
            onSaved={() => setTreeTick((t) => t + 1)}
          />
        ) : (
          <>
            <div className="h-11 shrink-0 border-b border-border" />
            <NoFile />
          </>
        )}
      </main>
    </div>
  );
}

function ancestors(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

function Tree(props: {
  dir: string;
  depth: number;
  folders: Map<string, FolderState>;
  expanded: Set<string>;
  openPath: string;
  onToggle(dir: string): void;
  onOpen(path: string): void;
  renaming: string | null;
  onStartRename(path: string): void;
  onRename(path: string, to: string): Promise<void>;
  onCancelRename(): void;
  onDelete(path: string): Promise<void>;
}) {
  const { dir, depth, folders, expanded, openPath, onToggle, onOpen, renaming } = props;
  const folder = folders.get(dir);
  const indent = { paddingLeft: `${depth * 14 + 8}px` };

  if (!folder || folder === "loading")
    return (
      <div className="flex items-center gap-2 py-1.5 text-sm text-subtle" style={indent}>
        <Loader className="size-3.5" /> Loading
      </div>
    );
  if ("error" in folder)
    return depth === 0 ? (
      <div className="px-2 pt-2">
        <Alert>{folder.error}</Alert>
      </div>
    ) : (
      <p className="truncate py-1.5 text-sm text-danger" style={indent} title={folder.error}>
        {folder.error}
      </p>
    );
  if (!folder.entries.length)
    return depth === 0 ? (
      <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-subtle">
        <FolderTree className="size-6" />
        This worktree has no files yet.
      </div>
    ) : (
      <p className="py-1.5 text-sm text-subtle italic" style={indent}>
        Empty
      </p>
    );

  return (
    <ul>
      {folder.entries.map((e) => {
        const isDir = e.type === "dir";
        const isOpen = isDir && expanded.has(e.path);
        const selected = e.path === openPath;
        const Icon = isDir ? (isOpen ? FolderOpen : Folder) : File;
        return (
          <li key={e.path}>
            {renaming === e.path ? (
              <RenameRow entry={e} style={indent} onRename={(to) => props.onRename(e.path, to)} onCancel={props.onCancelRename} />
            ) : (
            <div className={`group flex items-center rounded-lg transition-colors ${selected ? "bg-hover" : "hover:bg-hover"}`}>
            <button
              onClick={() => (isDir ? onToggle(e.path) : onOpen(e.path))}
              aria-expanded={isDir ? isOpen : undefined}
              aria-current={selected ? "page" : undefined}
              title={e.change ? `${e.path} · ${changeLabels[e.change]}` : e.path}
              style={indent}
              className={`flex h-9 min-w-0 flex-1 items-center gap-1.5 pr-1 text-left text-sm transition-colors md:h-7 ${
                selected ? "text-fg" : "text-muted hover:text-fg"
              }`}
            >
              <ChevronRight className={`size-3.5 shrink-0 text-subtle transition-transform ${isDir ? "" : "invisible"} ${isOpen ? "rotate-90" : ""}`} />
              <Icon className="size-4 shrink-0 text-subtle" />
              <span className={`min-w-0 flex-1 truncate ${e.change ? changeColors[e.change] : ""}`}>{e.name}</span>
              {e.change && (
                <span className={`shrink-0 text-[11px] font-medium ${changeColors[e.change]}`} aria-label={changeLabels[e.change]}>
                  {isDir ? <span className="block size-1.5 rounded-full bg-current" /> : e.change}
                </span>
              )}
            </button>
            <EntryMenu entry={e} onRename={() => props.onStartRename(e.path)} onDelete={() => props.onDelete(e.path)} />
            </div>
            )}
            {isOpen && <Tree {...props} dir={e.path} depth={depth + 1} />}
          </li>
        );
      })}
    </ul>
  );
}

function NoFile() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-sm text-subtle">
      <FileCode className="size-6" />
      Choose a file to view or edit it.
    </div>
  );
}

function Editor(props: { task: Task; path: string; lines?: Lines; refresh: string; onBack(): void; onDirty(dirty: boolean): void; onSaved(): void }) {
  const { task, path, lines, refresh, onBack, onDirty, onSaved } = props;
  const [file, setFile] = useState<FileContent | null>(null);
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const disk = useRef<{ content: string; version: string } | null>(null);
  const [savedContent, setSavedContent] = useState("");
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const dirty = file?.kind === "text" && text !== savedContent;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const load = useCallback(
    (force: boolean) =>
      readFileContent(task.id, path).then(
        (f) => {
          if (!force && dirtyRef.current) return;
          if (!force && f.kind === "text" && f.version === disk.current?.version) return;
          disk.current = f.kind === "text" ? { content: f.content, version: f.version } : null;
          setFile(f);
          setText(f.kind === "text" ? f.content : "");
          setSavedContent(f.kind === "text" ? f.content : "");
          setGeneration((g) => g + 1);
          setConflict(null);
          setSaveError("");
          setError("");
        },
        (e) => setError(errorMessage(e)),
      ),
    [task.id, path],
  );
  useEffect(() => void load(false), [load, refresh]);

  const save = async (baseVersion: string | null | undefined = disk.current?.version) => {
    if (saving || baseVersion === undefined) return;
    setSaving(true);
    setSaveError("");
    try {
      const r = await saveFileContent(task.id, path, text, baseVersion);
      if ("conflict" in r) setConflict(r);
      else {
        disk.current = { content: text, version: r.version };
        setSavedContent(text);
        setFile((f) => f && { ...f, size: r.size, change: r.change });
        setConflict(null);
        onSaved();
      }
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const working = task.status === "running" || task.status === "waiting";
  const slash = path.lastIndexOf("/");
  return (
    <>
      <div className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-2 border-b border-border bg-bg pr-2 pl-2 md:pl-4">
        <IconButton icon={ArrowLeft} label="Back to files" size="sm" className="md:hidden" onClick={onBack} />
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]" title={path}>
          <span className="truncate">
            {slash >= 0 && <span className="text-subtle">{path.slice(0, slash + 1)}</span>}
            <span className="font-medium">{path.slice(slash + 1)}</span>
          </span>
          {dirty && <span className="size-2 shrink-0 rounded-full bg-fg" role="status" aria-label="Unsaved changes" title="Unsaved changes" />}
        </p>
        {file?.change && <span className={`shrink-0 text-xs font-medium ${changeColors[file.change]}`}>{changeLabels[file.change]}</span>}
        {file && <span className="hidden shrink-0 text-xs text-subtle sm:inline">{formatSize(file.size)}</span>}
        {file?.kind === "text" && (
          <Button size="sm" variant={dirty ? "primary" : "ghost"} icon={saving ? Loader : Save} disabled={!dirty || saving} onClick={() => void save()} title={`Save (${saveKey})`}>
            {saving ? "Saving" : "Save"}
          </Button>
        )}
      </div>
      {file?.kind === "text" && working && (
        <p className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-1.5 text-xs text-muted">
          <TriangleAlert className="size-3.5 shrink-0 text-warning" />
          The agent is working; it may change this file too.
        </p>
      )}
      {(conflict || saveError) && (
        <div className="shrink-0 border-b border-border p-2">
          {conflict ? (
            <Alert tone="warning">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0 flex-1 text-fg">{conflict.conflict}. Reload to see the new version, or overwrite it with your edits.</span>
                <span className="flex gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => void load(true)}>
                    Reload theirs
                  </Button>
                  <Button size="sm" variant="primary" disabled={saving} onClick={() => void save(conflict.version)}>
                    Overwrite
                  </Button>
                </span>
              </div>
            </Alert>
          ) : (
            <Alert>{saveError}</Alert>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        {error ? (
          <div className="p-4">
            <Alert>{error}</Alert>
          </div>
        ) : !file ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-subtle">
            <Loader className="size-4" /> Loading
          </div>
        ) : file.kind === "text" ? (
          <CodeEditor key={generation} path={file.path} content={file.content} line={lines?.line} end={lines?.end} onChange={setText} onSave={() => void (dirtyRef.current && save())} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-subtle">
            <Binary className="size-6" />
            {file.kind === "binary" ? "This is a binary file, so it can't be shown here." : `This file is ${formatSize(file.size)}, too large to show here.`}
          </div>
        )}
      </div>
    </>
  );
}

function NewFile({ taskId, folder, onCancel, onCreated }: { taskId: string; folder: string; onCancel(): void; onCreated(path: string): void }) {
  const [path, setPath] = useState(folder ? `${folder}/` : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-2 px-3 pb-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const target = path.trim().replace(/^\/+/, "");
        if (!target || target.endsWith("/")) return setError("Type a file name");
        setBusy(true);
        setError("");
        try {
          const saved = await saveFileContent(taskId, target, "", null);
          if ("conflict" in saved) setError(saved.conflict);
          else onCreated(saved.path);
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input
        autoFocus
        value={path}
        onChange={(e) => setPath(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        placeholder="src/components/Button.tsx"
        aria-label="New file path"
        className="font-mono"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" icon={FilePlus} disabled={busy || !path.trim()}>
          Create
        </Button>
      </div>
      <Alert>{error}</Alert>
    </form>
  );
}

function EntryMenu({ entry, onRename, onDelete }: { entry: FileEntry; onRename(): void; onDelete(): Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <Menu
      trigger={({ open, toggle }) => (
        <IconButton
          icon={Ellipsis}
          label={`Actions for ${entry.name}`}
          size="sm"
          onClick={() => {
            setConfirming(false);
            toggle();
          }}
          className={`size-7! ${open ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"}`}
        />
      )}
    >
      {(close) => (
        <>
          <MenuItem
            icon={<Pencil className="size-4" />}
            onClick={() => {
              close();
              onRename();
            }}
          >
            Rename or move
          </MenuItem>
          <MenuSeparator />
          {confirming ? (
            <MenuItem
              danger
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                close();
                void onDelete();
              }}
            >
              <span className="block">Delete {entry.name}</span>
              <span className="block text-xs opacity-80">{entry.type === "dir" ? "Removes the folder and everything in it" : "Removes the file from this task"}</span>
            </MenuItem>
          ) : (
            <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => setConfirming(true)}>
              Delete…
            </MenuItem>
          )}
        </>
      )}
    </Menu>
  );
}

function RenameRow({ entry, style, onRename, onCancel }: { entry: FileEntry; style: CSSProperties; onRename(to: string): Promise<void>; onCancel(): void }) {
  const [to, setTo] = useState(entry.path);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const start = entry.path.length - entry.name.length;
    const dot = entry.type === "file" ? entry.name.lastIndexOf(".") : -1;
    el.focus();
    el.setSelectionRange(start, dot > 0 ? start + dot : entry.path.length);
  }, [entry]);
  return (
    <form
      style={style}
      className="py-1 pr-1"
      onSubmit={async (e) => {
        e.preventDefault();
        const target = to.trim().replace(/^\/+/, "");
        if (!target || target === entry.path) return onCancel();
        setBusy(true);
        await onRename(target);
        setBusy(false);
      }}
    >
      <Input
        ref={ref}
        value={to}
        disabled={busy}
        onChange={(e) => setTo(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onBlur={() => !busy && onCancel()}
        aria-label={`New path for ${entry.name}`}
        className="h-8! font-mono"
      />
    </form>
  );
}
