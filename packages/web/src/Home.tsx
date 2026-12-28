import type { AgentConfig, SetupCheck, Task } from "@atac/shared";
import { Bot, ChevronDown, ChevronRight, Circle, CircleCheck, Clock, GitBranch, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { AddProject, AddProjectDialog } from "./AddProject.tsx";
import { api } from "./api.ts";
import type { AppData } from "./App.tsx";
import {
  AgentOptionsMenu,
  Alert,
  COMPOSER_OPTIONS,
  MODE_OPTIONS,
  Composer,
  Dialog,
  errorMessage,
  FileDrop,
  IconButton,
  MiddleTruncate,
  ProjectIcon,
  Select,
  SignalIcon,
  taskSignal,
  useAttachments,
} from "./components/index.ts";
import { navigate } from "./router.ts";
import { openSettings, ProfileButton, type SettingsSection } from "./Settings.tsx";

type BranchList = { current: string; branches: { name: string; remote: boolean }[] };

function defaultBaseBranch(list: BranchList | null, remembered: string): string {
  const names = list?.branches.map((b) => b.name) ?? [];
  if (names.includes(remembered)) return remembered;
  if (list && names.includes(list.current)) return list.current;
  return names[0] ?? "";
}

function useBaseBranchChoice(projectId: string) {
  const [list, setList] = useState<({ projectId: string } & BranchList) | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    api.branches(projectId).then(
      (b) => live && setList({ projectId, ...b }),
      () => live && setList(null),
    );
    return () => void (live = false);
  }, [projectId]);
  const mine = list?.projectId === projectId ? list : null;
  const remembered = picked[projectId] ?? localStorage.getItem(BRANCH_KEY + projectId) ?? "";
  return {
    value: defaultBaseBranch(mine, remembered),
    options: (mine?.branches ?? []).map((b) => ({ value: b.name, label: b.remote ? `${b.name} (origin)` : b.name })),
    choose(name: string) {
      localStorage.setItem(BRANCH_KEY + projectId, name);
      setPicked((p) => ({ ...p, [projectId]: name }));
    },
  };
}

const BRANCH_KEY = "atac.baseBranch.";

export function Home({ app }: { app: AppData }) {
  const [projectId, setProjectId] = useState(app.projects[0]?.id ?? "");
  const [agentId, setAgentId] = useState(app.agents[0]?.id ?? "");
  const [config, setConfig] = useState<AgentConfig>({});
  const [prompt, setPrompt] = useState("");
  const attachments = useAttachments();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const branches = useBaseBranchChoice(projectId || app.projects[0]?.id || "");

  async function start() {
    setBusy(true);
    setError("");
    const project = projectId || app.projects[0]!.id;
    const agent = selectedAgent?.id ?? agentId;
    try {
      let task: Task;
      const baseRef = branches.value || undefined;
      if (!attachments.items.length) task = await api.createTask(project, agent, prompt, config, { baseRef });
      else {
        const title = prompt.trim() ? undefined : `Look at ${attachments.items[0]!.file.name}`;
        task = await api.createTask(project, agent, prompt, config, { start: false, title, baseRef });
        try {
          await api.prompt(task.id, prompt, await attachments.upload(task.id));
        } catch (e) {
          attachments.forget();
          await api.deleteTask(task.id).catch(() => {});
          throw e;
        }
        attachments.clear();
      }
      setPrompt("");
      await app.reload();
      navigate(`/t/${task.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const selectedProject = app.projects.find((p) => p.id === projectId) ?? app.projects[0];
  const selectedAgent = app.agents.find((a) => a.id === agentId) ?? app.agents[0];
  const listed = app.tasks.filter((t) => !t.archived);
  const needsYou = listed.filter((t) => t.status === "waiting");
  const open = listed.filter((t) => !["waiting", "merged", "discarded"].includes(t.status));
  const closed = listed.filter((t) => t.status === "merged" || t.status === "discarded").slice(0, 8);

  const phoneActions = (
    <span className="ml-auto flex items-center gap-0.5 lg:hidden">
      <IconButton icon={Search} label="Search threads" size="sm" onClick={app.search} />
      <ProfileButton app={app} />
    </span>
  );

  const pickers = (
    <>
      <Select
        leading={selectedProject && <ProjectIcon project={selectedProject} size="sm" />}
        aria-label="Project"
        value={selectedProject?.id ?? ""}
        onChange={(e) => (e.target.value === ADD_PROJECT ? setAdding(true) : setProjectId(e.target.value))}
        options={[...app.projects.map((p) => ({ value: p.id, label: p.name })), { value: ADD_PROJECT, label: "Add project…" }]}
      />
      {branches.options.length > 0 && (
        <Select icon={GitBranch} aria-label="Branch" value={branches.value} onChange={(e) => branches.choose(e.target.value)} options={branches.options} />
      )}
      <Select
        icon={Bot}
        aria-label="Agent"
        value={selectedAgent?.id ?? ""}
        onChange={(e) => {
          setAgentId(e.target.value);
          setConfig({});
        }}
        options={app.agents.map((a) => ({ value: a.id, label: a.name }))}
      />
    </>
  );

  return (
    <FileDrop label="Drop to attach" disabled={busy || app.projects.length === 0} onFiles={attachments.add} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col overflow-y-auto border-border bg-bg lg:mt-2 lg:mr-2 lg:rounded-t-lg lg:border-x lg:border-t lg:group-data-[collapsed]/main:mt-10.5 lg:group-data-[collapsed]/main:ml-2">
        <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 pt-3 pb-12 lg:pt-2">
          <section className="space-y-2 lg:my-auto lg:pb-[8vh]">
            <SetupChecklist app={app} />
            {app.projects.length === 0 ? (
              <>
                <div className="flex justify-end lg:hidden">{phoneActions}</div>
                <h1 className="pb-2 text-center text-xl font-semibold tracking-tight">Add a project to start</h1>
                <div className="rounded-xl border border-border bg-elevated p-4">
                  <AddProject app={app} onDone={setProjectId} />
                </div>
              </>
            ) : (
              <>
                <div className="flex min-w-0 items-center gap-0.5">
                  <div className="hidden min-w-0 flex-wrap items-center gap-0.5 sm:flex">{pickers}</div>
                  {phoneActions}
                </div>
                {adding && (
                  <AddProjectDialog
                    app={app}
                    onClose={(id) => {
                      setAdding(false);
                      if (id) setProjectId(id);
                    }}
                  />
                )}
                <Composer
                  value={prompt}
                  onChange={setPrompt}
                  onSubmit={start}
                  disabled={busy}
                  minRows={2}
                  autoFocus
                  attachments={attachments}
                  placeholder="What should the agent do?"
                  toolbar={
                    selectedAgent && (
                      <>
                        <AgentOptionsMenu side="bottom" options={selectedAgent.options} only={MODE_OPTIONS} value={{ ...selectedAgent.defaults, ...config }} onChange={setConfig} />
                        <AgentOptionsMenu side="bottom" options={selectedAgent.options} only={COMPOSER_OPTIONS} value={{ ...selectedAgent.defaults, ...config }} onChange={setConfig} usage={{ quota: selectedAgent.quota }} />
                      </>
                    )
                  }
                />
                <button
                  type="button"
                  onClick={() => setChoosing(true)}
                  aria-label="Project, branch and agent"
                  className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-subtle transition-colors hover:bg-hover hover:text-fg sm:hidden"
                >
                  {selectedProject && <ProjectIcon project={selectedProject} size="sm" />}
                  <span className="shrink-0">{selectedProject?.name}</span>
                  {branches.value && (
                    <>
                      <GitBranch className="ml-1 size-3.5 shrink-0" />
                      <MiddleTruncate text={branches.value} tail={8} />
                    </>
                  )}
                  {selectedAgent && (
                    <>
                      <Bot className="ml-1 size-3.5 shrink-0" />
                      <span className="truncate">{selectedAgent.name}</span>
                    </>
                  )}
                  <ChevronDown className="size-3.5 shrink-0" />
                </button>
                {choosing && (
                  <Dialog sheet label="Project, branch and agent" onClose={() => setChoosing(false)} className="sm:max-w-md">
                    <div className="flex h-12 items-center justify-between pr-2 pl-4">
                      <h2 className="text-sm font-medium">Start in</h2>
                      <IconButton icon={X} label="Close" size="sm" onClick={() => setChoosing(false)} />
                    </div>
                    <div className="flex flex-col items-start gap-1 px-2 pb-2">{pickers}</div>
                  </Dialog>
                )}
              </>
            )}
            <Alert>{error}</Alert>
          </section>

          <div className="space-y-8 pt-6 lg:hidden">
            {needsYou.length > 0 && <TaskList title="Needs you" tasks={needsYou} app={app} />}
            {open.length > 0 && <TaskList title="Open" tasks={open} app={app} />}
            {closed.length > 0 && <TaskList title="Recently closed" tasks={closed} app={app} />}
          </div>
        </div>
        <div aria-hidden className="pointer-events-none sticky bottom-0 -mt-8 h-8 shrink-0 bg-linear-to-t from-bg lg:hidden" />
      </div>
    </FileDrop>
  );
}

const ADD_PROJECT = "__add";

function since(ms: number): string {
  const minutes = Math.floor((Date.now() - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function SectionTitle({ children }: { children: string }) {
  return <h2 className="px-1 text-xs font-medium text-subtle">{children}</h2>;
}

function TaskList({ title, tasks, app }: { title: string; tasks: Task[]; app: AppData }) {
  return (
    <section className="space-y-2">
      <SectionTitle>{title}</SectionTitle>
      <div className="overflow-hidden rounded-xl border border-border">
        {tasks.map((t) => {
          const project = app.projects.find((p) => p.id === t.projectId);
          return (
          <button
            key={t.id}
            onClick={() => navigate(`/t/${t.id}`)}
            className="group flex w-full items-center gap-3 border-b border-border px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-hover"
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2.5">
                {project && <SignalIcon project={project} signal={taskSignal(t)} />}
                <span className="truncate text-sm font-medium">{t.title}</span>
              </div>
              <div className="mt-1 flex min-w-0 items-center gap-3 text-xs text-subtle">
                <span className="flex min-w-0 items-center gap-1">
                  <GitBranch className="size-3 shrink-0 opacity-70" />
                  <MiddleTruncate text={t.branch} />
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <Clock className="size-3 opacity-70" />
                  {since(t.updatedAt)}
                </span>
              </div>
            </div>
            <ChevronRight className="size-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" />
          </button>
          );
        })}
      </div>
    </section>
  );
}

const FIX: Partial<Record<SetupCheck["id"], SettingsSection>> = { agent: "models", github: "git" };

function SetupChecklist({ app }: { app: AppData }) {
  const [checks, setChecks] = useState<SetupCheck[] | null>(null);
  useEffect(() => {
    const load = () => void api.setupChecks().then(setChecks, () => {});
    load();
    addEventListener("focus", load);
    const t = setInterval(load, 5000);
    return () => (removeEventListener("focus", load), clearInterval(t));
  }, [app.agents]);
  if (!checks || checks.every((c) => !c.required || c.ok)) return null;
  const done = checks.filter((c) => c.ok).length;
  return (
    <div className="mb-6 rounded-xl border border-border bg-elevated p-2">
      <div className="flex items-baseline justify-between px-2 pt-1 pb-2">
        <h2 className="text-sm font-medium">Finish setting up ATAC</h2>
        <span className="text-xs text-muted">
          {done} of {checks.length}
        </span>
      </div>
      <ul>
        {checks.map((c) => {
          const fix = FIX[c.id];
          const Icon = c.ok ? CircleCheck : Circle;
          const body = (
            <>
              <Icon className={`mt-0.5 size-4 shrink-0 ${c.ok ? "text-muted" : "text-subtle"}`} />
              <span className="min-w-0 flex-1">
                <span className={`block text-sm ${c.ok ? "text-muted" : "text-fg"}`}>
                  {c.title}
                  {!c.required && !c.ok && <span className="text-subtle"> · optional</span>}
                </span>
                <span className="block truncate text-xs text-muted">{c.detail}</span>
              </span>
              {fix && !c.ok && <ChevronRight className="mt-0.5 size-4 shrink-0 text-subtle" />}
            </>
          );
          return (
            <li key={c.id}>
              {fix && !c.ok ? (
                <button onClick={() => openSettings(fix)} className="flex w-full items-start gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-hover">
                  {body}
                </button>
              ) : (
                <div className="flex items-start gap-3 px-2 py-2">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
