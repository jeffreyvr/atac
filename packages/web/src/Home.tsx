import type { AgentConfig, SetupCheck, Task } from "@atac/shared";
import { Bot, ChevronRight, Circle, CircleCheck, GitBranch, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { AddProject, AddProjectDialog } from "./AddProject.tsx";
import { api } from "./api.ts";
import type { AppData } from "./App.tsx";
import {
  AgentOptionsMenu,
  Alert,
  COMPOSER_OPTIONS,
  Composer,
  errorMessage,
  FileDrop,
  IconButton,
  ProjectIcon,
  Select,
  StatusBadge,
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

  return (
    <FileDrop label="Drop to attach" disabled={busy || app.projects.length === 0} onFiles={attachments.add} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col overflow-y-auto border-border bg-bg lg:mt-2 lg:mr-2 lg:rounded-t-lg lg:border-x lg:border-t lg:group-data-[collapsed]/main:ml-2">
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
                <div className="flex min-w-0 flex-wrap items-center gap-0.5">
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
                      <AgentOptionsMenu side="bottom" options={selectedAgent.options} only={COMPOSER_OPTIONS} value={{ ...selectedAgent.defaults, ...config }} onChange={setConfig} usage={{ quota: selectedAgent.quota }} />
                    )
                  }
                />
              </>
            )}
            <Alert>{error}</Alert>
          </section>

          <div className="space-y-10 pt-10 lg:hidden">
            {needsYou.length > 0 && <TaskList title="Needs you" tasks={needsYou} app={app} />}
            {open.length > 0 && <TaskList title="Open" tasks={open} app={app} />}
            {closed.length > 0 && <TaskList title="Recently closed" tasks={closed} app={app} />}
          </div>
        </div>
      </div>
    </FileDrop>
  );
}

const ADD_PROJECT = "__add";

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
              <div className="truncate text-sm font-medium">{t.title}</div>
              <div className="mt-1 flex items-center gap-3">
                <StatusBadge status={t.status} />
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-subtle">
                  {project && <ProjectIcon project={project} size="sm" />}
                  <span className="truncate">
                    {project?.name} · {app.agents.find((a) => a.id === t.agentId)?.name ?? t.agentId}
                  </span>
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
