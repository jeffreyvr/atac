import type { AgentInfo, AuthState, Profile, Project, Task } from "@atac/shared";
import { Archive, ArrowDownUp, Check, ChevronRight, PanelLeft, Plus, Search, WifiOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./api.ts";
import { AuthScreen } from "./AuthScreen.tsx";
import { DesktopSignIn } from "./DesktopSignIn.tsx";
import { handleDesktopMenu } from "./desktop.ts";
import { Alert, IconButton, Menu, MenuItem, MenuLabel, SignalIcon, SignalMark, strongestSignal, taskSignal } from "./components/index.ts";
import { Home } from "./Home.tsx";
import { navigate, useRoute } from "./router.ts";
import { filesUrl } from "./FilesPanel.tsx";
import { actionFor, formatCombo, isMac, TAB_FOR_ACTION, useBindings } from "./keybindings.ts";
import { SearchDialog } from "./Search.tsx";
import { openSettings, ProfileButton, SettingsDialog } from "./Settings.tsx";
import { socket, useConnected } from "./socket.ts";
import { DeleteArchivedButton, ProjectMenu } from "./ProjectMenu.tsx";
import { TaskMenu } from "./TaskMenu.tsx";
import { TaskView } from "./TaskView.tsx";
import { hideSplash } from "./splash.ts";
import { setTopColor } from "./theme.ts";

type SortOrder = "recent" | "name";
const SORT_KEY = "atac.sidebarSort";
const COLLAPSED_KEY = "atac.sidebarCollapsed";

export type AppData = {
  projects: Project[];
  tasks: Task[];
  agents: AgentInfo[];
  profile: Profile;
  setProfile(profile: Profile): void;
  reload(): Promise<void>;
  signOut(): void;
  search(): void;
};

export function App() {
  const route = useRoute();
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [data, setData] = useState<Pick<AppData, "projects" | "tasks" | "agents" | "profile"> | null>(null);
  const connected = useConnected();
  const [sort, setSortState] = useState<SortOrder>(() => (localStorage.getItem(SORT_KEY) === "name" ? "name" : "recent"));
  const setSort = (s: SortOrder) => {
    localStorage.setItem(SORT_KEY, s);
    setSortState(s);
  };
  const [collapsed, setCollapsedState] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const toggleSidebar = useCallback(() => {
    setCollapsedState((c) => {
      localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      return !c;
    });
  }, []);
  const sidebarWidth = useSidebarWidth();
  const [searching, setSearching] = useState(false);
  const keys = useBindings();
  useEffect(() => handleDesktopMenu({ settings: () => openSettings("sectionList") }), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Off a Mac these are Ctrl keys, which terminals and the code editor need (kill line, Tab, tmux prefix).
      if (!isMac && (e.target as HTMLElement).closest?.(".cm-editor, .xterm")) return;
      const action = actionFor(e);
      if (action === "search") setSearching(true);
      else if (action === "sidebar") toggleSidebar();
      else if (action === "settings") openSettings("sectionList");
      else if (action && action in TAB_FOR_ACTION) {
        const id = location.pathname.match(/^\/t\/(\w+)/)?.[1];
        if (!id) return;
        const tab = TAB_FOR_ACTION[action as keyof typeof TAB_FOR_ACTION];
        navigate(tab === "feed" ? `/t/${id}` : tab === "files" ? filesUrl(id) : `/t/${id}/${tab}`, true);
      }
      else if (action === "newThread") {
        setSearching(false);
        openSettings(null);
        navigate("/");
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("main textarea")?.focus());
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);
  const [showArchived, setShowArchived] = useState(false);
  const [menuError, setMenuError] = useState("");
  const collapsedProjects = useCollapsedProjects();

  const checkAuth = useCallback(() => api.authState().then(setAuth), []);
  useEffect(() => void checkAuth(), [checkAuth]);

  const reload = useCallback(async () => {
    try {
      const [projects, tasks, agents, profile] = await Promise.all([api.projects(), api.tasks(), api.agents(), api.profile()]);
      setData({ projects, tasks, agents, profile });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) void checkAuth();
    }
  }, [checkAuth]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    void reload();
    socket.start();
    const stopTasks = socket.onTask((task) =>
      setData((d) => d && { ...d, tasks: [task, ...d.tasks.filter((t) => t.id !== task.id)].sort((a, b) => b.updatedAt - a.updatedAt) }),
    );
    const stopAgents = socket.onAgents((agents) => setData((d) => d && { ...d, agents }));
    const stopRemoved = socket.onTaskRemoved((id) => setData((d) => d && { ...d, tasks: d.tasks.filter((t) => t.id !== id) }));
    return () => {
      stopTasks();
      stopRemoved();
      stopAgents();
    };
  }, [auth?.authenticated, reload]);

  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && auth?.authenticated && void reload();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [auth?.authenticated, reload]);

  useEffect(() => setTopColor(route.name === "task" ? "--surface" : "--bg"), [route.name]);

  const ready = !!auth && (!auth.authenticated || route.name === "desktop" || !!data);
  useEffect(() => void (ready && hideSplash()), [ready]);

  if (!auth) return null;
  if (!auth.authenticated)
    return <AuthScreen hasCredentials={auth.hasCredentials} initialCode={route.name === "pair" ? route.code : undefined} onDone={checkAuth} />;
  if (route.name === "desktop") return <DesktopSignIn {...route} />;
  if (!data) return null;

  const app: AppData = { ...data, reload, setProfile: (profile) => setData((d) => d && { ...d, profile }), signOut: () => void api.logout().then(checkAuth), search: () => setSearching(true) };
  const openTask = route.name === "task" ? data.tasks.find((t) => t.id === route.id) : undefined;
  const groups = data.projects
    .map((project) => ({ project, tasks: data.tasks.filter((t) => t.projectId === project.id && t.status !== "discarded" && !t.archived) }))
    .filter((g) => g.tasks.length > 0);
  if (sort === "recent") groups.sort((a, b) => b.tasks[0]!.updatedAt - a.tasks[0]!.updatedAt);
  const archived = data.tasks.filter((t) => t.archived);

  return (
    <div className="flex h-full bg-surface">
      <aside style={{ width: sidebarWidth.width }} className={`safe-top relative hidden shrink-0 flex-col bg-surface ${collapsed ? "" : "lg:flex"}`}>
        <SidebarResizer {...sidebarWidth} />
        <div data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-0.5 pr-2 pl-4">
          <span className="mr-auto font-brand text-[11px] tracking-[0.2em] text-subtle select-none titlebar:invisible">ATAC</span>
          <SidebarControls onSearch={() => setSearching(true)} onToggle={toggleSidebar} />
        </div>
        <div className="flex items-center gap-0.5 pt-1 pr-2 pb-1 pl-4">
          <span className="mr-auto text-xs font-medium text-subtle">Projects</span>
          <Menu align="end" trigger={({ toggle }) => <IconButton icon={ArrowDownUp} label="Sort projects" size="sm" onClick={toggle} />}>
            {(close) => (
              <>
                <MenuLabel>Sort projects by</MenuLabel>
                {(
                  [
                    ["recent", "Recent activity"],
                    ["name", "Name"],
                  ] as const
                ).map(([value, label]) => (
                  <MenuItem
                    key={value}
                    active={sort === value}
                    onClick={() => {
                      setSort(value);
                      close();
                    }}
                  >
                    <span className="flex items-center justify-between">
                      {label}
                      {sort === value && <Check className="size-4" />}
                    </span>
                  </MenuItem>
                ))}
              </>
            )}
          </Menu>
          <IconButton icon={Plus} label={`New thread (${formatCombo(keys.newThread)})`} size="sm" onClick={() => navigate("/")} />
        </div>
        {menuError && (
          <div className="px-3 pb-2">
            <Alert>{menuError}</Alert>
          </div>
        )}
        <nav className="flex-1 space-y-px overflow-y-auto px-2 pb-3">
          {groups.map(({ project, tasks }) => (
            <ProjectGroup
              key={project.id}
              project={project}
              tasks={tasks}
              activeId={openTask?.id}
              allTasks={data.tasks}
              closed={collapsedProjects.ids.includes(project.id)}
              onToggle={() => collapsedProjects.toggle(project.id)}
              onChanged={reload}
              onError={setMenuError}
            />
          ))}
          {archived.length > 0 && (
            <div className="pt-4">
              <button
                onClick={() => setShowArchived((s) => !s)}
                className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-sm text-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <Archive className="size-5 p-0.5" />
                <span className="flex-1 text-left">Archived ({archived.length})</span>
                <ChevronRight className={`size-3.5 transition-transform ${showArchived ? "rotate-90" : ""}`} />
              </button>
              {showArchived && (
                <>
                  {archived.map((t) => (
                    <TaskRow key={t.id} task={t} active={openTask?.id === t.id} onError={setMenuError} muted />
                  ))}
                  <DeleteArchivedButton archived={archived} onError={setMenuError} className="h-8 w-full px-2.5" />
                </>
              )}
            </div>
          )}
        </nav>
        <div className="flex items-center gap-2 px-2 py-2">
          <ProfileButton app={app} withName />
          {!connected && (
            <span className="flex items-center gap-1.5 text-xs text-warning">
              <WifiOff className="size-3.5" /> Reconnecting
            </span>
          )}
        </div>
      </aside>

      {/* The status bar shows what's behind it, so on a phone the strip takes the color of the screen's top: the tabs of a thread, Home's page. */}
      <main
        data-tauri-drag-region
        data-collapsed={collapsed || undefined}
        className={`safe-top group/main relative flex min-w-0 flex-1 flex-col bg-surface ${route.name === "task" ? "" : "max-lg:bg-bg"}`}
      >
        {collapsed && (
          <div className="absolute top-1.5 left-2 z-20 hidden gap-0.5 lg:flex titlebar:left-20">
            <SidebarControls onSearch={() => setSearching(true)} onToggle={toggleSidebar} collapsed />
          </div>
        )}
        {collapsed && (
          <div className="absolute bottom-2 left-2 z-20 hidden lg:flex">
            <ProfileButton app={app} />
          </div>
        )}
        {!connected && (
          <div className="flex items-center justify-center gap-1.5 bg-warning/10 py-1 text-xs text-warning lg:hidden">
            <WifiOff className="size-3.5" /> Reconnecting
          </div>
        )}
        {route.name === "task" && openTask ? (
          <TaskView key={openTask.id} task={openTask} tab={route.tab} app={app} />
        ) : route.name === "task" ? (
          <div className="flex-1 bg-bg p-6 text-sm text-muted">Task not found.</div>
        ) : (
          <Home app={app} />
        )}
      </main>
      <SettingsDialog app={app} />
      {searching && <SearchDialog app={app} onClose={() => setSearching(false)} />}
    </div>
  );
}


function SidebarControls({ onSearch, onToggle, collapsed }: { onSearch(): void; onToggle(): void; collapsed?: boolean }) {
  const keys = useBindings();
  return (
    <>
      <IconButton icon={Search} label={`Search (${formatCombo(keys.search)})`} size="sm" onClick={onSearch} />
      <IconButton icon={PanelLeft} label={`${collapsed ? "Show" : "Hide"} sidebar (${formatCombo(keys.sidebar)})`} size="sm" onClick={onToggle} />
    </>
  );
}

const WIDTH_KEY = "atac.sidebarWidth";
const DEFAULT_WIDTH = 272;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
const clampWidth = (w: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));

function useSidebarWidth() {
  const [width, setWidthState] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return saved ? clampWidth(saved) : DEFAULT_WIDTH;
  });
  const setWidth = useCallback((w: number) => {
    const next = clampWidth(w);
    localStorage.setItem(WIDTH_KEY, String(next));
    setWidthState(next);
  }, []);
  return { width, setWidth };
}

function SidebarResizer({ width, setWidth }: { width: number; setWidth(w: number): void }) {
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startWidth = width;
    setDragging(true);
    document.documentElement.style.cursor = "col-resize";
    const onMove = (ev: PointerEvent) => setWidth(startWidth + ev.clientX - startX);
    const onUp = () => {
      setDragging(false);
      document.documentElement.style.cursor = "";
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        if (e.key === "ArrowLeft") setWidth(width - step);
        else if (e.key === "ArrowRight") setWidth(width + step);
        else return;
        e.preventDefault();
      }}
      className="group/resize absolute inset-y-0 -right-1.5 z-30 flex w-3 cursor-col-resize touch-none justify-center outline-none"
    >
      <span
        className={`w-px transition-colors delay-100 group-hover/resize:bg-border-strong group-focus-visible/resize:bg-border-strong ${dragging ? "bg-border-strong" : ""}`}
      />
    </div>
  );
}

const COLLAPSED_PROJECTS_KEY = "atac.collapsedProjects";
const SHOWN_THREADS = 5;

function useCollapsedProjects() {
  const [ids, setIds] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLLAPSED_PROJECTS_KEY) ?? "[]");
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const toggle = (id: string) =>
    setIds((list) => {
      const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
      localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify(next));
      return next;
    });
  return { ids, toggle };
}

function visibleThreads(tasks: Task[], activeId: string | undefined, closed: boolean, showAll: boolean): Task[] {
  const listed = closed ? [] : showAll ? tasks : tasks.slice(0, SHOWN_THREADS);
  const active = tasks.find((t) => t.id === activeId);
  return active && !listed.includes(active) ? [...listed, active] : listed;
}

function ProjectGroup({
  project,
  tasks,
  allTasks,
  activeId,
  closed,
  onToggle,
  onChanged,
  onError,
}: {
  project: Project;
  tasks: Task[];
  allTasks: Task[];
  activeId?: string;
  closed: boolean;
  onToggle(): void;
  onChanged(): Promise<void>;
  onError(message: string): void;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = visibleThreads(tasks, activeId, closed, showAll);
  const hidden = tasks.length - SHOWN_THREADS;
  return (
    <div className="pt-3 first:pt-0">
      <div className="group/project flex h-8 items-center rounded-md pr-1 transition-colors hover:bg-hover">
        <button onClick={onToggle} aria-expanded={!closed} className="flex h-full min-w-0 flex-1 items-center gap-2.5 pl-2 text-left">
          <SignalIcon project={project} size="md" signal={closed ? strongestSignal(tasks) : null} />
          <span className="min-w-0 truncate text-sm text-fg">{project.name}</span>
          <ChevronRight
            className={`size-3.5 shrink-0 text-subtle opacity-0 transition group-hover/project:opacity-100 group-focus-visible/project:opacity-100 ${closed ? "" : "rotate-90"}`}
          />
        </button>
        <ProjectMenu project={project} tasks={allTasks} revealOnHover onChanged={onChanged} onError={onError} />
      </div>
      {shown.map((t) => (
        <TaskRow key={t.id} task={t} active={activeId === t.id} onError={onError} />
      ))}
      {!closed && hidden > 0 && (
        <button
          onClick={() => setShowAll((v) => !v)}
          className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-subtle transition-colors hover:bg-hover hover:text-fg"
        >
          <span className="size-5 shrink-0" />
          {showAll ? "Show less" : `Show ${hidden} more`}
        </button>
      )}
    </div>
  );
}

function TaskRow({ task, active, muted, onError }: { task: Task; active: boolean; muted?: boolean; onError(message: string): void }) {
  return (
    <div className={`group flex h-8 items-center rounded-md pr-1 transition-colors hover:bg-hover ${active ? "bg-hover" : ""}`}>
      <button onClick={() => navigate(`/t/${task.id}`)} className="flex h-full min-w-0 flex-1 items-center gap-2.5 pl-2 text-left">
        <span className="flex size-5 shrink-0 items-center justify-center">
          <SignalMark signal={active && taskSignal(task) === "done" ? null : taskSignal(task)} />
        </span>
        <span className={`min-w-0 flex-1 truncate text-sm ${active ? "font-medium text-fg" : muted ? "text-subtle" : "text-muted group-hover:text-fg"}`}>{task.title}</span>
      </button>
      <TaskMenu task={task} reveal onError={onError} />
    </div>
  );
}
