import type { ContentBlock, ToolCallContent } from "@agentclientprotocol/sdk/unstable";
import type { HistoryPage, Preview, PromptAttachment, Task, TaskEvent } from "@atac/shared";
import {
  AppWindow,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  FileDiff as FileDiffIcon,
  FlaskConical,
  FolderTree,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Upload,
  Archive,
  SendHorizontal,
  ShieldQuestion,
  Square,
  SquareCheck,
  SquareTerminal,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, rawFileUrl } from "./api.ts";
import type { AppData } from "./App.tsx";
import { SecretsRequest, type SecretsRequestItem } from "./SecretsRequest.tsx";
import {
  AgentOptionsMenu,
  Alert,
  Button,
  COMPOSER_OPTIONS,
  MODE_OPTIONS,
  confetti,
  Composer,
  FileDrop,
  FindBar,
  CopyButton,
  errorMessage,
  IconButton,
  Logo,
  Menu,
  MenuItem,
  MenuSeparator,
  Markdown,
  MiddleTruncate,
  ProjectIcon,
  StatusDot,
  Tab,
  Tabs,
  FileGallery,
  uploadedFiles,
  useLightbox,
  type FeedFile,
  useAttachments,
  Loader,
  TestRunCard,
  testRuns,
  type TestRun,
} from "./components/index.ts";
import { PreviewPanel } from "./PreviewPanel.tsx";
import { TaskMenu } from "./TaskMenu.tsx";
import { FilesPanel, filesUrl } from "./FilesPanel.tsx";
import { FileFinder } from "./FileFinder.tsx";
import { actionFor, formatCombo, isMac, useBindings, type Action } from "./keybindings.ts";
import { navigate, type TaskTab } from "./router.ts";

const TAB_SHORTCUT: Record<TaskTab, Action> = { feed: "tabFeed", review: "tabReview", preview: "tabPreview", files: "tabFiles", terminal: "tabTerminal" };
import { TerminalPanel } from "./TerminalPanel.tsx";
import { markSeen } from "./seen.ts";
import { socket } from "./socket.ts";

export function TaskView({ task, tab, app }: { task: Task; tab: TaskTab; app: AppData }) {
  // Opening a thread loads its newest page; older pages load as the feed scrolls up.
  const [feed, setFeed] = useState<{ taskId: string } & HistoryPage>({ taskId: task.id, events: [], before: null });
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setFeed({ taskId: task.id, events: [], before: null });
    setLoading(true);
    return socket.subscribe(task.id, (update) => {
      if (update.kind === "page") {
        setLoading(false);
        setFeed({ taskId: task.id, events: update.events, before: update.before });
      } else if (update.events.length) setFeed((f) => ({ ...f, events: [...f.events, ...update.events] }));
    });
  }, [task.id]);
  const events = feed.taskId === task.id ? feed.events : [];
  // A page that arrives after the thread reloaded or the user switched tasks no longer joins up with the feed.
  const prependOlder = (page: HistoryPage, from: number) =>
    setFeed((f) => (f.taskId === task.id && f.before === from ? { ...f, events: [...page.events, ...f.events], before: page.before } : f));

  const keys = useBindings();
  const [findingFile, setFindingFile] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Off a Mac this is a Ctrl key, which the terminal needs (Ctrl+P is the previous command).
      if (!isMac && (e.target as HTMLElement).closest?.(".xterm")) return;
      if (actionFor(e) !== "findFile") return;
      e.preventDefault();
      setFindingFile(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => setFindingFile(false), [task.id]);

  const [find, setFind] = useState<{ taskId: string; requests: number } | null>(null);
  const openFind = () => {
    setFind((f) => ({ taskId: task.id, requests: (f?.requests ?? 0) + 1 }));
    if (tab !== "feed") navigate(`/t/${task.id}`, true);
  };
  useEffect(() => {
    if (tab !== "feed") return;
    const onKey = (e: KeyboardEvent) => {
      if (actionFor(e) !== "find") return;
      e.preventDefault();
      setFind((f) => ({ taskId: task.id, requests: (f?.requests ?? 0) + 1 }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, task.id]);

  const [previewMountedFor, setPreviewMountedFor] = useState<string | null>(null);
  useEffect(() => {
    if (tab === "preview") setPreviewMountedFor(task.id);
  }, [tab, task.id]);
  const mountPreview = tab === "preview" || previewMountedFor === task.id;

  useEffect(() => markSeen(task.id), [task.id, task.updatedAt]);

  // Celebrate only a merge seen live, not opening a task that was merged earlier.
  const seen = useRef({ id: task.id, status: task.status });
  useEffect(() => {
    const prev = seen.current;
    seen.current = { id: task.id, status: task.status };
    if (prev.id === task.id && prev.status !== "merged" && task.status === "merged") confetti();
  }, [task.id, task.status]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        data-tauri-drag-region
        className="flex items-end gap-1 px-2 pt-1.5 lg:group-data-[collapsed]/main:pl-28 titlebar:max-lg:pl-20 titlebar:lg:group-data-[collapsed]/main:pl-44"
      >
        <IconButton icon={ArrowLeft} label="Back" size="sm" className="mb-0.5 lg:hidden" onClick={() => navigate("/")} />
        <Tabs className="flex-1">
          {(
            [
              ["feed", task.title, undefined],
              ["review", "Review", FileDiffIcon],
              ["preview", "Preview", AppWindow],
              ["files", "Files", FolderTree],
              ["terminal", "Terminal", SquareTerminal],
            ] as const
          ).map(([value, label, icon]) => (
            <Tab
              key={value}
              active={tab === value}
              onSelect={() => navigate(value === "feed" ? `/t/${task.id}` : value === "files" ? filesUrl(task.id) : `/t/${task.id}/${value}`, true)}
              label={label}
              icon={icon}
              iconOnPhones
              shortcut={keys[TAB_SHORTCUT[value]] ? formatCombo(keys[TAB_SHORTCUT[value]]) : undefined}
              {...(value === "feed" && {
                className: "max-w-64 flex-1 sm:flex-none",
                lead: <StatusDot status={task.status} />,
                trailing: <TaskMenu task={task} className="size-6" onFind={openFind} />,
              })}
            />
          ))}
        </Tabs>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border bg-bg lg:mr-2 lg:rounded-t-lg lg:border-x lg:group-data-[collapsed]/main:ml-2">
      {tab === "feed" ? (
        <Feed
          task={task}
          events={events}
          before={feed.taskId === task.id ? feed.before : null}
          onOlder={prependOlder}
          loading={loading}
          app={app}
          findRequests={find?.taskId === task.id ? find.requests : null}
          onCloseFind={() => setFind(null)}
        />
      ) : tab === "review" ? (
        <Review task={task} events={events} reload={app.reload} />
      ) : tab === "files" ? (
        <FilesPanel task={task} onFind={() => setFindingFile(true)} findShortcut={keys.findFile ? formatCombo(keys.findFile) : undefined} />
      ) : tab === "terminal" ? (
        <TerminalPanel task={task} />
      ) : null}
      {mountPreview && (
        <div className={tab === "preview" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <PreviewPanel key={task.id} task={task} active={tab === "preview"} onTaskCreated={app.reload} />
        </div>
      )}
      </div>
      {findingFile && <FileFinder taskId={task.id} onClose={() => setFindingFile(false)} />}
    </div>
  );
}

function PromptBubble({ text }: { text: string }) {
  const body = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [text, expanded]);
  const folded = overflows && !expanded;
  return (
    <div className="max-w-[85%] rounded-2xl bg-hover px-4 py-2.5 text-chat leading-relaxed">
      <div
        ref={body}
        className={`break-words whitespace-pre-wrap ${expanded ? "" : "max-h-60 overflow-hidden"} ${folded ? "[mask-image:linear-gradient(to_bottom,black_65%,transparent)]" : ""}`}
      >
        {text}
      </div>
      {overflows && (
        <button onClick={() => setExpanded((x) => !x)} className="mt-1 flex items-center gap-1 text-muted transition-colors hover:text-fg">
          {expanded ? "Show less" : "Show more"}
          <ChevronDown className={`size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  );
}

type FeedItem =
  | { kind: "prompt"; key: string; text: string; label?: string; attachments?: PromptAttachment[] }
  | { kind: "message"; key: string; text: string; thought: boolean }
  | { kind: "tool"; key: string; title: string; status: string; toolKind?: string; files?: FeedFile[] }
  | { kind: "files"; key: string; caption?: string; files: FeedFile[] }
  | { kind: "tools"; key: string; tools: Extract<FeedItem, { kind: "tool" }>[] }
  | { kind: "plan"; key: string; entries: { content: string; status: string }[] }
  | { kind: "permission"; key: string; requestId: string; title: string; options: { optionId: string; name: string; kind: string }[]; resolved: string | null | undefined }
  | ({ kind: "secrets"; key: string } & SecretsRequestItem)
  | { kind: "notice"; key: string; text: string; tone: "danger" | "info" | "success" | "warning" }
  | { kind: "tests"; key: string; run: TestRun };

const IMAGE_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const guessType = (name: string) => IMAGE_EXT[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

function contentFile(taskId: string, block: ContentBlock): FeedFile | null {
  const href = (uri: string) => {
    if (/^https?:/.test(uri)) return uri;
    if (!uri.startsWith("file://")) return null;
    try {
      return rawFileUrl(taskId, decodeURIComponent(uri.slice(7)));
    } catch {
      return null;
    }
  };
  const served = typeof block._meta?.atacHref === "string" ? block._meta.atacHref : null;
  if (block.type === "image") return { name: block.uri?.split("/").pop() || "Image", href: served ?? `data:${block.mimeType};base64,${block.data}`, type: block.mimeType };
  if (block.type === "resource_link") {
    const link = href(block.uri);
    return link ? { name: block.name, href: link, type: block.mimeType ?? guessType(block.name), size: block.size ?? undefined } : null;
  }
  if (block.type === "resource") {
    const r = block.resource;
    const name = r.uri.split("/").pop() || "File";
    const type = r.mimeType ?? guessType(name);
    if ("blob" in r && type.startsWith("image/")) return { name, href: served ?? `data:${type};base64,${r.blob}`, type };
    const link = href(r.uri);
    return link ? { name, href: link, type } : null;
  }
  return null;
}

const toolFiles = (taskId: string, content: ToolCallContent[] | null | undefined) =>
  (content ?? []).flatMap((c) => (c.type === "content" ? (contentFile(taskId, c.content) ?? []) : []));

function toFeed(events: TaskEvent[], taskId: string): FeedItem[] {
  const items: FeedItem[] = [];
  const tools = new Map<string, Extract<FeedItem, { kind: "tool" }>>();
  const perms = new Map<string, Extract<FeedItem, { kind: "permission" }>>();
  const secretAsks = new Map<string, Extract<FeedItem, { kind: "secrets" }>>();
  const runs = new Map<string, Extract<FeedItem, { kind: "tests" }>>();
  for (const e of events) {
    switch (e.type) {
      case "prompt":
        items.push({ kind: "prompt", key: `p${e.seq}`, text: e.text, label: e.label, attachments: e.attachments });
        break;
      case "update": {
        const u = e.update;
        if (u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") {
          const thought = u.sessionUpdate === "agent_thought_chunk";
          const last = items.at(-1);
          if (u.content.type !== "text") {
            const file = thought ? null : contentFile(taskId, u.content);
            if (!file) break;
            if (last?.kind === "files" && !last.caption) last.files.push(file);
            else items.push({ kind: "files", key: `f${e.seq}`, files: [file] });
            break;
          }
          if (last?.kind === "message" && last.thought === thought) last.text += u.content.text;
          else items.push({ kind: "message", key: `m${e.seq}`, text: u.content.text, thought });
        } else if (u.sessionUpdate === "tool_call") {
          const item = { kind: "tool" as const, key: `t${e.seq}`, title: u.title, status: u.status ?? "pending", toolKind: u.kind, files: toolFiles(taskId, u.content) };
          tools.set(u.toolCallId, item);
          items.push(item);
        } else if (u.sessionUpdate === "tool_call_update") {
          const item = tools.get(u.toolCallId);
          if (item) {
            if (u.status) item.status = u.status;
            if (u.title) item.title = u.title;
            if (u.content) item.files = toolFiles(taskId, u.content);
          }
        } else if (u.sessionUpdate === "plan") {
          const last = items.at(-1);
          const plan = { kind: "plan" as const, key: `pl${e.seq}`, entries: u.entries.map((x) => ({ content: x.content, status: x.status })) };
          if (last?.kind === "plan") items[items.length - 1] = plan;
          else items.push(plan);
        }
        break;
      }
      case "permission": {
        const item = {
          kind: "permission" as const,
          key: `r${e.seq}`,
          requestId: e.requestId,
          title: e.toolCall.title ?? "The agent wants to run a tool",
          options: e.options,
          resolved: undefined,
        };
        perms.set(e.requestId, item);
        items.push(item);
        break;
      }
      case "permission_resolved": {
        const item = perms.get(e.requestId);
        if (item) item.resolved = e.optionId;
        break;
      }
      case "secrets_request": {
        const item = { kind: "secrets" as const, key: `k${e.seq}`, requestId: e.requestId, reason: e.reason, secrets: e.secrets, provided: undefined };
        secretAsks.set(e.requestId, item);
        items.push(item);
        break;
      }
      case "secrets_resolved": {
        const item = secretAsks.get(e.requestId);
        if (item) item.provided = e.provided;
        break;
      }
      case "stop":
        if (e.stopReason !== "end_turn") items.push({ kind: "notice", key: `s${e.seq}`, text: `Stopped: ${e.stopReason.replace("_", " ")}`, tone: "info" });
        break;
      case "error":
        items.push({ kind: "notice", key: `e${e.seq}`, text: e.message, tone: "danger" });
        break;
      case "notice":
        items.push({ kind: "notice", key: `n${e.seq}`, text: e.message, tone: e.tone });
        break;
      case "media":
        items.push({ kind: "files", key: `f${e.seq}`, caption: e.caption, files: uploadedFiles(taskId, e.attachments) });
        break;
      case "test_run": {
        const item = runs.get(e.runId);
        if (item) item.run = { ...item.run, ...e };
        else {
          const added = { kind: "tests" as const, key: `t${e.seq}`, run: e };
          runs.set(e.runId, added);
          items.push(added);
        }
        break;
      }
    }
  }
  return groupTools(items);
}

function groupTools(items: FeedItem[]): FeedItem[] {
  const out: FeedItem[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.kind !== "tool") out.push(item);
    else if (last?.kind === "tools") last.tools.push(item);
    else if (last?.kind === "tool") out[out.length - 1] = { kind: "tools", key: `g${last.key}`, tools: [last, item] };
    else out.push(item);
  }
  return out;
}

const toolVerbs: Record<string, [string, string, string]> = {
  execute: ["Ran", "command", "commands"],
  read: ["Read", "file", "files"],
  edit: ["Edited", "file", "files"],
  delete: ["Deleted", "file", "files"],
  move: ["Moved", "file", "files"],
  search: ["Ran", "search", "searches"],
  fetch: ["Fetched", "page", "pages"],
  think: ["Thought", "time", "times"],
};

function summarize(tools: Extract<FeedItem, { kind: "tool" }>[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const k = toolVerbs[t.toolKind ?? ""] ? t.toolKind! : "other";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const parts = [...counts].map(([k, n]) => {
    const [verb, one, many] = toolVerbs[k] ?? ["Used", "tool", "tools"];
    return `${verb} ${n} ${n === 1 ? one : many}`;
  });
  const text = parts.join(", ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const planIcons: Record<string, LucideIcon> = { completed: CircleCheck, in_progress: CircleDot };

// One quiet line of agent activity: the verb a shade brighter than what it acted on, the way a
// log reads. Expands in place when there is more to show.
function ActivityLine({
  verb,
  detail,
  mono,
  status,
  open,
  onToggle,
}: {
  verb: string;
  detail: string;
  mono?: boolean;
  status: "active" | "failed" | "done";
  open?: boolean;
  onToggle?: () => void;
}) {
  const body = (
    <>
      <span className={`min-w-0 truncate ${status === "active" ? "animate-pulse" : ""}`} title={`${verb} ${detail}`}>
        <span className="text-muted transition-colors group-hover:text-fg">{verb}</span>{" "}
        <span className={mono ? "font-mono text-[0.9em]" : ""}>{detail}</span>
      </span>
      {status === "failed" && <X className="size-3.5 shrink-0 text-danger" aria-label="Failed" />}
      {onToggle && <ChevronRight className={`size-3.5 shrink-0 opacity-0 transition group-hover:opacity-100 ${open ? "rotate-90 opacity-100" : ""}`} />}
    </>
  );
  const className = "group flex max-w-full items-center gap-1.5 text-left text-chat text-subtle";
  return onToggle ? (
    <button onClick={onToggle} aria-expanded={open} className={className}>
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}

const toolState = (status: string) => (status === "failed" ? "failed" : status === "completed" ? "done" : "active");

function ToolRow({ tool }: { tool: Extract<FeedItem, { kind: "tool" }> }) {
  const isCommand = tool.toolKind === "execute";
  const space = tool.title.indexOf(" ");
  const [verb, detail] = isCommand || space < 0 ? [toolVerbs[tool.toolKind ?? ""]?.[0] ?? "Used", tool.title] : [tool.title.slice(0, space), tool.title.slice(space + 1)];
  const row = <ActivityLine verb={verb} detail={detail} mono={isCommand} status={toolState(tool.status)} />;
  if (!tool.files?.length) return row;
  return (
    <div className="space-y-2">
      {row}
      <FileGallery files={tool.files} align="start" />
    </div>
  );
}

function ToolGroup({ tools }: { tools: Extract<FeedItem, { kind: "tool" }>[] }) {
  const failed = tools.some((t) => t.status === "failed");
  const active = tools.find((t) => t.status === "pending" || t.status === "in_progress");
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? failed;
  const summary = summarize(tools);
  const space = summary.indexOf(" ");
  return (
    <div>
      <ActivityLine
        verb={summary.slice(0, space)}
        detail={summary.slice(space + 1) + (active && !isOpen ? ` · ${active.title}` : "")}
        status={active ? "active" : failed ? "failed" : "done"}
        open={isOpen}
        onToggle={() => setOpen(!isOpen)}
      />
      {isOpen && (
        <div className="mt-2 ml-1 space-y-1.5 border-l border-border pl-3.5">
          {tools.map((t) => (
            <ToolRow key={t.key} tool={t} />
          ))}
        </div>
      )}
    </div>
  );
}

function Thought({ text, thinking, task }: { text: string; thinking: boolean; task: Task }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <ActivityLine verb={thinking ? "Thinking" : "Thought"} detail="" status={thinking ? "active" : "done"} open={open} onToggle={() => setOpen(!open)} />
      {open && (
        <div className="mt-2 ml-1 border-l border-border pl-3.5 text-subtle">
          <Markdown task={task} className="text-chat">
            {text}
          </Markdown>
        </div>
      )}
    </div>
  );
}

function AtacPrompt({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-turn="" className="rounded-xl border border-border bg-surface">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm text-muted transition-colors hover:text-fg">
        <Logo className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{label}</span>
        <ChevronDown className={`size-4 shrink-0 text-subtle transition-transform ${open ? "" : "-rotate-90"}`} />
      </button>
      {open && (
        <div className="border-t border-border px-4 py-3 text-muted">
          <Markdown>{text}</Markdown>
        </div>
      )}
    </div>
  );
}

const scrolledUpTo = new Map<string, number>();

type FeedProps = {
  task: Task;
  events: TaskEvent[];
  /** Cursor for the page before `events`, or null when they start the thread. */
  before: number | null;
  onOlder(page: HistoryPage, from: number): void;
  loading: boolean;
  app: AppData;
  findRequests: number | null;
  onCloseFind(): void;
};

function Feed({ task, events, before, onOlder, loading, app, findRequests, onCloseFind }: FeedProps) {
  const agent = app.agents.find((a) => a.id === task.agentId);
  const items = useMemo(() => toFeed(events, task.id), [events, task.id]);
  const context = useMemo(() => {
    const u = events.findLast((e) => e.type === "update" && e.update.sessionUpdate === "usage_update");
    return u?.type === "update" && u.update.sessionUpdate === "usage_update" ? { used: u.update.used, size: u.update.size } : null;
  }, [events]);
  const working = task.status === "running" || task.status === "waiting";
  const answers = useMemo(() => {
    const ends = new Map<number, string>();
    let parts: string[] = [];
    items.forEach((item, i) => {
      if (item.kind === "prompt") parts = [];
      else if (item.kind === "message" && !item.thought) parts.push(item.text.trim());
      const next = items[i + 1];
      const ended = next ? next.kind === "prompt" : !working;
      if (ended && parts.length) ends.set(i, parts.join("\n\n"));
    });
    return ends;
  }, [items, working]);
  const [text, setText] = useState("");
  const attachments = useAttachments();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const { onClick: openImage, lightbox } = useLightbox();
  const closed = task.status === "merged" || task.status === "discarded";

  const pinned = useRef(true);
  const scrollToBottom = () => bottom.current?.scrollIntoView({ block: "end" });
  useLayoutEffect(() => {
    const top = scrolledUpTo.get(task.id);
    scrolledUpTo.delete(task.id);
    if (top !== undefined && events.length && scroller.current) scroller.current.scrollTop = top;
    else scrollToBottom();
  }, []);

  const last = events.at(-1);
  const followedSeq = useRef(last?.seq);
  useEffect(() => {
    if (last?.seq === followedSeq.current) return;
    followedSeq.current = last?.seq;
    if (pinned.current || last?.type === "prompt") scrollToBottom();
  }, [last]);
  const queued = task.queued.length;
  const queuedBefore = useRef(queued);
  useEffect(() => {
    if (queued > queuedBefore.current) scrollToBottom();
    queuedBefore.current = queued;
  }, [queued]);

  const [older, setOlder] = useState<{ loading: boolean; error: string }>({ loading: false, error: "" });
  const olderState = useRef({ before, busy: false, failed: false });
  olderState.current.before = before;
  /** Distance from the feed's bottom edge to the viewport's top, held while older events go in above. */
  const anchor = useRef<number | null>(null);
  async function loadOlder(auto = false) {
    const from = olderState.current.before;
    if (from === null || olderState.current.busy || (auto && olderState.current.failed)) return;
    olderState.current.busy = true;
    olderState.current.failed = false;
    setOlder({ loading: true, error: "" });
    try {
      const page = await api.history(task.id, from);
      const el = scroller.current;
      if (el && page.events.length) anchor.current = el.scrollHeight - el.scrollTop;
      onOlder(page, from);
      setOlder({ loading: false, error: "" });
    } catch (e) {
      olderState.current.failed = true;
      setOlder({ loading: false, error: errorMessage(e) });
    } finally {
      olderState.current.busy = false;
    }
  }
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;

  // Keep what the user was reading in place when older events go in above it.
  const firstSeq = events[0]?.seq;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && anchor.current !== null) el.scrollTop = el.scrollHeight - anchor.current;
    anchor.current = null;
  }, [firstSeq]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    pinned.current = atBottom();
    const onScroll = () => {
      pinned.current = atBottom();
      if (pinned.current) scrolledUpTo.delete(task.id);
      else scrolledUpTo.set(task.id, el.scrollTop);
      if (el.scrollTop < el.clientHeight) void loadOlderRef.current(true);
    };
    const onLoad = (e: Event) => e.target instanceof HTMLImageElement && pinned.current && scrollToBottom();
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("load", onLoad, true);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("load", onLoad, true);
    };
  }, []);

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function renderItem(item: FeedItem) {
    switch (item.kind) {
      case "prompt":
        if (item.label) return <AtacPrompt key={item.key} label={item.label} text={item.text} />;
        return (
          <div key={item.key} data-turn="" className="flex flex-col items-end gap-1.5">
            {item.attachments?.length ? <FileGallery files={uploadedFiles(task.id, item.attachments)} /> : null}
            {item.text && <PromptBubble text={item.text} />}
          </div>
        );
      case "message":
        return item.thought ? (
          <Thought key={item.key} text={item.text} thinking={working && item === items.at(-1)} task={task} />
        ) : (
          <Markdown key={item.key} task={task} className="text-chat">
            {item.text}
          </Markdown>
        );
      case "files":
        return (
          <div key={item.key} className="space-y-1.5">
            {item.caption && <p className="text-sm text-muted">{item.caption}</p>}
            <FileGallery files={item.files} align="start" />
          </div>
        );
      case "tool":
        return <ToolRow key={item.key} tool={item} />;
      case "tools":
        return <ToolGroup key={item.key} tools={item.tools} />;
      case "plan":
        return (
          <ul key={item.key} className="space-y-1.5 rounded-xl border border-border bg-surface px-4 py-3 text-sm">
            {item.entries.map((x, i) => {
              const Icon = planIcons[x.status] ?? Circle;
              return (
                <li key={i} className={`flex items-start gap-2 ${x.status === "completed" ? "text-subtle line-through" : ""}`}>
                  <Icon className={`mt-0.5 size-4 shrink-0 ${x.status === "in_progress" ? "text-fg" : ""}`} />
                  {x.content}
                </li>
              );
            })}
          </ul>
        );
      case "permission":
        return (
          <div
            key={item.key}
            className={`space-y-3 rounded-xl border p-4 ${item.resolved === undefined ? "border-warning/30 bg-warning/5" : "border-border bg-surface"}`}
          >
            <div className="flex items-start gap-2.5">
              <ShieldQuestion className={`mt-0.5 size-4 shrink-0 ${item.resolved === undefined ? "text-warning" : "text-subtle"}`} />
              <div className="min-w-0">
                <p className={`text-xs font-medium ${item.resolved === undefined ? "text-warning" : "text-subtle"}`}>Permission needed</p>
                <p className="text-sm">{item.title}</p>
              </div>
            </div>
            {item.resolved === undefined ? (
              <div className="flex flex-wrap gap-2">
                {item.options.map((o) => (
                  <Button
                    key={o.optionId}
                    size="sm"
                    variant={o.kind === "allow_once" ? "primary" : o.kind.startsWith("allow") ? "outline" : "ghost"}
                    onClick={() => act(() => api.answerPermission(task.id, item.requestId, o.optionId))}
                  >
                    {o.name}
                  </Button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-subtle">
                {item.resolved ? `Answered: ${item.options.find((o) => o.optionId === item.resolved)?.name ?? item.resolved}` : "Cancelled"}
              </p>
            )}
          </div>
        );
      case "secrets":
        return <SecretsRequest key={item.key} taskId={task.id} item={item} />;
      case "tests":
        return <TestRunCard key={item.key} run={item.run} />;
      case "notice":
        return (
          <Alert key={item.key} tone={item.tone}>
            <Linkified text={item.text} />
          </Alert>
        );
    }
  }

  return (
    <FileDrop label="Drop to attach" disabled={closed || sending} onFiles={attachments.add} className="flex min-h-0 flex-1 flex-col">
        {lightbox}
        {findRequests !== null && <FindBar root={scroller} requestCount={findRequests} onClose={onCloseFind} />}
        <div ref={scroller} onClick={openImage} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6">
            {loading && !items.length && (
              <div role="status" className="flex justify-center pt-8 text-subtle">
                <Loader className="size-4" label="Loading thread" />
              </div>
            )}
            {before !== null && (
              <div className="flex flex-col items-center gap-2">
                <Button size="sm" variant="ghost" disabled={older.loading} onClick={() => void loadOlder()}>
                  {older.loading ? <Loader className="size-4" label="Loading earlier messages" /> : "Load earlier messages"}
                </Button>
                <Alert>{older.error}</Alert>
              </div>
            )}
            {items.map((item, i) => (
              <Fragment key={item.key}>
                {renderItem(item)}
                {answers.has(i) && (
                  <div className="-mt-2 -ml-1.5 flex">
                    <CopyButton text={answers.get(i)!} label="Copy answer" />
                  </div>
                )}
              </Fragment>
            ))}
            {task.status === "running" && !loading && (
              <div className="flex items-center gap-2 text-sm text-subtle">
                <Loader className="size-4" /> Working
              </div>
            )}
            {task.queued.map((q) => (
              <div key={q.id} className="flex flex-col items-end gap-1 opacity-60">
                <div className="flex max-w-[85%] items-start gap-1 rounded-2xl border border-dashed border-border-strong py-1.5 pr-1.5 pl-4 text-sm leading-relaxed">
                  <span className="min-w-0 py-1 break-words whitespace-pre-wrap">{q.text || q.attachments.map((a) => a.name).join(", ")}</span>
                  <IconButton icon={SendHorizontal} label="Send now (stops the current turn)" size="sm" className="size-7" onClick={() => act(() => api.sendNow(task.id, q.id))} />
                  <IconButton icon={X} label="Remove queued message" size="sm" className="-ml-1 size-7" onClick={() => act(() => api.unqueue(task.id, q.id))} />
                </div>
                <span className="pr-2 text-xs text-subtle">Queued{q.text && q.attachments.length ? ` · ${q.attachments.length} file${q.attachments.length > 1 ? "s" : ""}` : ""}</span>
              </div>
            ))}
            <div ref={bottom} />
          </div>
        </div>

        {!closed && (
          <div className="safe-bottom px-3 pt-2 sm:px-6">
            <div className="mx-auto max-w-3xl space-y-2">
              <Alert>{error}</Alert>
              <Composer
                value={text}
                onChange={setText}
                working={working}
                disabled={sending}
                attachments={attachments}
                placeholder={working ? "Queue a follow-up…" : "Follow up…"}
                onStop={() => act(() => api.cancel(task.id))}
                toolbar={
                  agent && (
                    <>
                      <AgentOptionsMenu
                        options={agent.options}
                        only={MODE_OPTIONS}
                        value={{ ...agent.defaults, ...task.config }}
                        onChange={(config) => act(() => api.setTaskConfig(task.id, config))}
                      />
                      <AgentOptionsMenu
                        options={agent.options}
                        only={COMPOSER_OPTIONS}
                        value={{ ...agent.defaults, ...task.config }}
                        onChange={(config) => act(() => api.setTaskConfig(task.id, config))}
                        usage={{ context, quota: agent.quota }}
                      />
                    </>
                  )
                }
                onSubmit={() =>
                  act(async () => {
                    setSending(true);
                    try {
                      await api.prompt(task.id, text, attachments.items.length ? await attachments.upload(task.id) : []);
                      setText("");
                      attachments.clear();
                    } finally {
                      setSending(false);
                    }
                  })
                }
              />
              <TaskBranchLine task={task} app={app} />
            </div>
          </div>
        )}
    </FileDrop>
  );
}

function TaskBranchLine({ task, app }: { task: Task; app: AppData }) {
  const project = app.projects.find((p) => p.id === task.projectId);
  return (
    <div className="flex min-w-0 items-center gap-4 px-3 pb-1 text-xs text-subtle">
      <span className="flex min-w-0 items-center gap-1.5" title={`Started from ${task.baseRef}, and merges into it`}>
        <GitBranch className="size-3.5 shrink-0" />
        <MiddleTruncate text={task.branch} />
        <span className="shrink-0">from {task.baseRef}</span>
      </span>
      {project && (
        <span className="flex min-w-0 shrink-0 items-center gap-1.5">
          <ProjectIcon project={project} size="sm" />
          <span className="truncate">{project.name}</span>
        </span>
      )}
    </div>
  );
}

type FileDiff = { path: string; lines: string[]; added: number; removed: number };

function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: FileDiff | null = null;
  for (const line of text.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/ b\/(.*)$/);
      current = { path: m?.[1] ?? line, lines: [], added: 0, removed: 0 };
      files.push(current);
    } else if (current) {
      if (/^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename (from|to) )/.test(line)) continue;
      current.lines.push(line);
      if (line.startsWith("+")) current.added++;
      else if (line.startsWith("-")) current.removed++;
    }
  }
  return files;
}

function DiffLine({ line }: { line: string }) {
  const kind = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : "ctx";
  const row = { add: "bg-success/10", del: "bg-danger/10", hunk: "bg-surface text-subtle", ctx: "text-muted" }[kind];
  const marker = { add: "text-success", del: "text-danger", hunk: "", ctx: "text-subtle" }[kind];
  if (kind === "hunk") return <div className={`px-4 py-1 ${row}`}>{line}</div>;
  return (
    <div className={`flex px-4 ${row}`}>
      <span className={`w-4 shrink-0 select-none ${marker}`}>{line[0] ?? " "}</span>
      <span>{line.slice(1) || " "}</span>
    </div>
  );
}

function Linkified({ text }: { text: string }) {
  return text.split(/(https?:\/\/[^\s]+)/).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noreferrer" className="underline underline-offset-2">
        {part.replace(/^https?:\/\/(www\.)?/, "")}
      </a>
    ) : (
      part
    ),
  );
}

/** The latest test run on the Review tab, so a merge happens with the tests' result in view. */
function ReviewTests({
  taskId,
  tests,
  lastRun,
  onStarted,
  onError,
}: {
  taskId: string;
  tests: Preview["tests"];
  lastRun: TestRun | undefined;
  onStarted(tests: Preview["tests"]): void;
  onError(e: unknown): void;
}) {
  const [starting, setStarting] = useState(false);
  const running = starting || tests?.running || lastRun?.status === "running";
  const run = async () => {
    setStarting(true);
    try {
      onStarted((await api.runTests(taskId)).tests);
    } catch (e) {
      onError(e);
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="space-y-2">
      {lastRun ? (
        <TestRunCard run={lastRun} />
      ) : (
        <p className="flex items-center gap-2.5 rounded-xl border border-dashed border-border px-4 py-3 text-sm text-subtle">
          <FlaskConical className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">No test run in this task yet.</span>
        </p>
      )}
      {tests && (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" icon={running ? Loader : FlaskConical} disabled={running} onClick={run}>
            {running ? "Running the tests" : lastRun ? "Run the tests again" : "Run the tests"}
          </Button>
        </div>
      )}
    </div>
  );
}

const delegatedNote = "The agent is writing the commit message, then it publishes. Follow along in the chat.";

const KEEP_OPEN_KEY = "atac.keepOpenAfterMerge";

function Review({ task, events, reload }: { task: Task; events: TaskEvent[]; reload(): Promise<void> }) {
  const [files, setFiles] = useState<FileDiff[] | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [keepOpen, setKeepOpen] = useState(() => localStorage.getItem(KEEP_OPEN_KEY) === "1");
  const closed = task.status === "merged" || task.status === "discarded";
  const working = task.status === "running" || task.status === "waiting";
  const toggleKeepOpen = () =>
    setKeepOpen((v) => {
      localStorage.setItem(KEEP_OPEN_KEY, v ? "0" : "1");
      return !v;
    });

  const lastStop = events.findLast((e) => e.type === "stop" || e.type === "status")?.seq ?? 0;
  const lastRun = testRuns(events).at(-1);
  const [tests, setTests] = useState<Preview["tests"]>(null);
  useEffect(() => {
    if (!closed) api.preview(task.id).then((p) => setTests(p.tests), () => setTests(null));
  }, [task.id, closed, lastStop, lastRun?.status]);

  useEffect(() => {
    if (closed) {
      setFiles([]);
      setError("");
      setDone("");
      return;
    }
    api.diff(task.id).then(
      (d) => setFiles(parseDiff(d)),
      (e) => setError(errorMessage(e)),
    );
  }, [task.id, task.status, task.updatedAt, lastStop]);

  async function act(fn: () => Promise<unknown>, success?: (result: any) => string) {
    setBusy(true);
    setError("");
    setDone("");
    try {
      const result = await fn();
      if (success) setDone(success(result));
      setFiles(parseDiff(await api.diff(task.id)));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Archive and Delete on a closed task are the last step, so they go back to the task list.
  async function leave(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      navigate("/", true);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const toggle = (path: string) =>
    setCollapsed((s) => {
      const next = new Set(s);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const total = files?.reduce((n, f) => ({ a: n.a + f.added, r: n.r + f.removed }), { a: 0, r: 0 });

  return (
    <>
      {!closed && (
        <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
          <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-subtle">
            {files?.length ? (
              <>
                <span className="truncate">
                  {files.length} file{files.length > 1 ? "s" : ""}
                  <span className="max-sm:hidden"> changed against {task.baseRef}</span>
                </span>
                <span className="shrink-0 font-medium text-success">+{total!.a}</span>
                <span className="shrink-0 font-medium text-danger">−{total!.r}</span>
              </>
            ) : (
              <span className="truncate">Against {task.baseRef}</span>
            )}
          </p>
          <IconButton
            icon={Trash2}
            label="Discard this task"
            size="sm"
            className="hover:bg-danger/10 hover:text-danger"
            disabled={busy}
            onClick={() => confirm("Discard this task and delete its branch?") && act(() => api.discard(task.id))}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={GitPullRequest}
            disabled={busy || working || !files?.length}
            onClick={() => act(() => api.openPullRequest(task.id), (pr) => ("delegated" in pr ? delegatedNote : `Pull request #${pr.number}: ${pr.url}`))}
          >
            Open PR
          </Button>
          <Menu
            trigger={({ toggle }) => (
              <Button variant="primary" size="sm" icon={GitMerge} disabled={busy || working || !files?.length} onClick={toggle}>
                Merge <ChevronDown className="size-3.5 opacity-70" />
              </Button>
            )}
          >
            {(close) => (
              <>
                <MenuItem icon={<GitMerge className="size-4" />} onClick={() => (close(), act(() => api.merge(task.id, false, keepOpen), (r) => ("delegated" in r ? delegatedNote : "")))}>
                  Merge into {task.baseRef}
                </MenuItem>
                <MenuItem icon={<Upload className="size-4" />} onClick={() => (close(), act(() => api.merge(task.id, true, keepOpen), (r) => ("delegated" in r ? delegatedNote : "")))}>
                  Merge and push {task.baseRef}
                </MenuItem>
                <MenuItem icon={keepOpen ? <SquareCheck className="size-4" /> : <Square className="size-4" />} active={keepOpen} onClick={toggleKeepOpen}>
                  Keep the task open after merging
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  icon={<Upload className="size-4" />}
                  onClick={() => (close(), act(() => api.pushBranch(task.id), (r) => ("delegated" in r ? delegatedNote : `Pushed ${r.branch} to origin.`)))}
                >
                  Push this branch only
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-3 px-3 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6">
          {!closed && (tests || lastRun) && (
            <ReviewTests
              taskId={task.id}
              tests={tests}
              lastRun={lastRun}
              onStarted={setTests}
              onError={(e) => setError(errorMessage(e))}
            />
          )}
          {files === null ? null : files.length === 0 ? (
            closed ? (
              <div className="flex flex-col items-center gap-3 py-16 text-center">
                <div className={`flex size-12 items-center justify-center rounded-full ${task.status === "merged" ? "bg-success/10 text-success" : "bg-surface text-subtle"}`}>
                  {task.status === "merged" ? <GitMerge className="size-6" /> : <Trash2 className="size-6" />}
                </div>
                <p className="text-sm font-medium">{task.status === "merged" ? `Merged into ${task.baseRef}` : "Discarded"}</p>
                <p className="max-w-xs text-xs text-subtle">
                  {task.status === "merged" ? "The changes are in the base branch now and the worktree was cleaned up." : "The branch and its worktree were deleted."}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  {!task.archived && (
                    <Button variant="outline" icon={Archive} disabled={busy} onClick={() => leave(() => api.archive(task.id, true))}>
                      Archive
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    icon={Trash2}
                    disabled={busy}
                    onClick={() =>
                      confirm("Delete this task for good? Its history goes too.") && leave(() => api.deleteTask(task.id))
                    }
                  >
                    Delete
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-subtle">
                <FileDiffIcon className="size-6" />
                No changes yet.
              </div>
            )
          ) : (
            <>
              {files.map((f) => {
                const isOpen = !collapsed.has(f.path);
                return (
                  <section key={f.path} className="overflow-hidden rounded-xl border border-border">
                    <header className="flex items-center gap-2 bg-surface py-1.5 pr-1.5 pl-3">
                      <button onClick={() => toggle(f.path)} className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-sm">
                        {isOpen ? <ChevronDown className="size-4 shrink-0 text-subtle" /> : <ChevronRight className="size-4 shrink-0 text-subtle" />}
                        <span className="truncate font-medium">{f.path}</span>
                      </button>
                      <span className="text-xs font-medium text-success">+{f.added}</span>
                      <span className="text-xs font-medium text-danger">−{f.removed}</span>
                      {!closed && (
                        <Button variant="ghost" size="sm" icon={Undo2} disabled={busy || working} onClick={() => act(() => api.revert(task.id, f.path))}>
                          Revert
                        </Button>
                      )}
                    </header>
                    {isOpen && (
                      <pre className="overflow-x-auto border-t border-border py-1 font-mono text-xs leading-5">
                        {f.lines.map((l, i) => (
                          <DiffLine key={i} line={l} />
                        ))}
                      </pre>
                    )}
                  </section>
                );
              })}
            </>
          )}
          <Alert>{error}</Alert>
          <Alert tone="success">{done && <Linkified text={done} />}</Alert>
        </div>
      </div>
    </>
  );
}
