import type { PermissionOption, QuotaMeter, QuotaPool, SessionConfigOption, SessionUpdate, StopReason, ToolCallUpdate } from "@agentclientprotocol/sdk/unstable";

export type { PermissionOption, QuotaMeter, QuotaPool, SessionConfigOption, SessionUpdate, StopReason, ToolCallUpdate };

export type SkillInfo = { name: string; description: string; enabled: boolean; conflict?: string };

export type SkillSource = { id: string; url: string; label: string; commit: string; updatedAt: number; skills: SkillInfo[]; claudeOnly: string[] };

export type Project = {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  icon: string | null;
  iconUploaded: boolean;
};

export type TaskStatus = "running" | "waiting" | "idle" | "error" | "merged" | "discarded";

export type Task = {
  id: string;
  projectId: string;
  title: string;
  agentId: string;
  branch: string;
  baseRef: string;
  worktree: string;
  status: TaskStatus;
  config: AgentConfig;
  archived: boolean;
  queued: QueuedPrompt[];
  createdAt: number;
  updatedAt: number;
};

export type QueuedPrompt = { id: string; text: string; attachments: PromptAttachment[] };

export type AgentConfig = Record<string, string | boolean>;

export type AgentInfo = {
  id: string;
  name: string;
  preset: string | null;
  command: string[] | null;
  customCommand: boolean;
  defaults: AgentConfig;
  options: SessionConfigOption[] | null;
  /** The account's quota as the agent last reported it over ACP's `quota/status`, or null if it never has. */
  quota: AgentQuota | null;
};

export type AgentQuota = { pools: QuotaPool[]; reportedAt: number };

export type AgentPreset = {
  id: string;
  name: string;
  description: string;
  command: string[] | null;
  installed: boolean;
  install: string;
  /** Shell line that installs the CLI if needed and starts its sign-in, run in a server terminal. */
  setup: string | null;
  /** Shell line that updates the CLI to its latest version, run in a server terminal. Null when ATAC updates it or it can't update it. */
  update: string | null;
};

export type TaskEvent = { seq: number; ts: number } & TaskEventData;

export type PromptAttachment = { name: string; relPath: string; type: string; size: number };

export type TaskEventData =
  | { type: "prompt"; text: string; label?: string; attachments?: PromptAttachment[] }
  | { type: "notice"; message: string; tone: "success" | "info" | "warning" }
  | { type: "media"; source: "screenshot" | "file"; caption?: string; attachments: PromptAttachment[] }
  | { type: "update"; update: SessionUpdate }
  | { type: "permission"; requestId: string; toolCall: ToolCallUpdate; options: PermissionOption[] }
  | { type: "permission_resolved"; requestId: string; optionId: string | null }
  | { type: "secrets_request"; requestId: string; reason?: string; secrets: SecretRequestItem[] }
  /** Only the names the user saved; values never enter the event log. `null` when they declined or the turn ended. */
  | { type: "secrets_resolved"; requestId: string; provided: string[] | null }
  /** A test run's start (status "running") and its end, which share a runId. */
  | { type: "test_run"; runId: string; status: TestRunStatus; command: string; isolated: boolean; exitCode?: number; durationMs?: number; output?: string }
  | { type: "stop"; stopReason: StopReason }
  | { type: "error"; message: string }
  | { type: "status"; status: TaskStatus };

/** Events oldest first. `before` is the cursor for the next older page, or null when there is nothing older. */
export type HistoryPage = { events: TaskEvent[]; before: number | null };

export type ClientMessage =
  | { type: "subscribe"; taskId: string; after: number }
  | { type: "unsubscribe"; taskId: string }
  /** Whether someone is using this window right now: shown, focused, and touched in the last few minutes. */
  | { type: "presence"; active: boolean };

export type ServerMessage =
  | { type: "event"; taskId: string; event: TaskEvent }
  /** The newest page of a thread, replacing what the client had. Older pages come from `GET /api/tasks/:id/history?before=`. */
  | ({ type: "history"; taskId: string } & HistoryPage)
  /** Every event after the `after` the client subscribed with, continuing what it had. */
  | { type: "catchup"; taskId: string; events: TaskEvent[] }
  | { type: "task"; task: Task }
  | { type: "task_removed"; taskId: string }
  | { type: "agents"; agents: AgentInfo[] };

export type SecretRequestItem = { name: string; description?: string; saved: boolean };

export type PreviewDomainState = {
  domain: string | null;
  source: "flag" | "detected" | null;
  candidate: string | null;
  problem: string | null;
  checkedAt: number | null;
};

export type PreviewShare = { id: string; url: string; createdAt: number; expiresAt: number };

export type PreviewSharing =
  | { available: false; reason: string }
  | { available: true; shareEnvironment: Record<string, string>; links: PreviewShare[] };

/** A preview secret as the API shows it: the value never leaves the server. */
export type ProjectSecret = { name: string; updatedAt: number };

export type PreviewGitHub = { on: boolean; login: string | null; overriddenBySecret: boolean };

export type PreviewStatus = "unavailable" | "unconfigured" | "stopped" | "starting" | "running" | "error";

/** `error` means ATAC couldn't run the command, such as when the Compose project failed to start. */
export type TestRunStatus = "running" | "passed" | "failed" | "error";

/** `tests` is the project's `x-atac.test` config, or null when it has none. */
export type Preview = {
  status: PreviewStatus;
  url: string | null;
  error: string | null;
  tests: { command: string; isolated: boolean; running: boolean } | null;
};

export type AuthState = { authenticated: boolean; hasCredentials: boolean };

export type Profile = { name: string; avatar: string | null };

export type GitHubState = {
  connected: boolean;
  source: "atac" | "gh" | null;
  login: string | null;
  /** Whether task agents get the token as GH_TOKEN, for gh and git push. */
  shareWithAgents: boolean;
  clientId: "env" | "saved" | "built-in" | null;
  device: { userCode: string; verificationUri: string; expiresAt: number; error: string | null } | null;
  orgs: string[] | null;
  oauthAppAccessUrl: string | null;
};

export type GitHubRepo = { fullName: string; private: boolean; description: string | null; cloneUrl: string; pushedAt: string | null };

export type SetupCheck = {
  id: "agent" | "github" | "docker" | "https";
  ok: boolean;
  required: boolean;
  title: string;
  detail: string;
};

export type FolderEntry = { name: string; path: string; repo: boolean };
export type FolderListing = { path: string; parent: string | null; entries: FolderEntry[]; repo: boolean };

export type UpdateChannel = "stable" | "main";
/** How this ATAC got here, which decides how it updates: itself, by the user with git, or by downloading the Mac app again. */
export type InstallKind = "service" | "checkout" | "desktop";

export type UpdateState = {
  version: string;
  commit: string | null;
  channel: UpdateChannel;
  install: InstallKind;
  /** `download` is the release's Mac app, when it has one. */
  latest: { version: string; notes: string; url: string; download: string | null } | null;
  available: boolean;
  checkedAt: number | null;
  checkError: string | null;
  status: "idle" | "waiting" | "updating" | "restarting" | "failed";
  step: string | null;
  error: string | null;
  last: { from: string; to: string; result: "updated" | "rolled-back"; at: number } | null;
};

export type GitIdentity = { name: string; email: string; source: "saved" | "github" | "git" | "default" };

export type McpTokenAccess = "read" | "write";

export type McpToken = { id: string; name: string; access: McpTokenAccess; createdAt: number; lastUsedAt: number | null };

export function selectChoices(option: SessionConfigOption): { value: string; name: string; description?: string | null }[] {
  if (option.type !== "select") return [];
  return option.options.flatMap((o) => ("group" in o ? o.options : [o]));
}

export type TerminalInfo = { id: string; name: string; title: string | null };

export type TerminalClientMessage = { type: "resize"; cols: number; rows: number } | { type: "restart" };

export type TerminalServerMessage =
  | { type: "attached"; fresh: boolean; replay: boolean }
  | { type: "exit"; reason: "exited" | "removed" | "closed" | "shutdown"; code: number | null };

export type DictationEngine = "auto" | "local" | "groq" | "openai" | "custom";
export type DictationProvider = Exclude<DictationEngine, "auto">;

export type DictationModel = {
  id: string;
  name: string;
  size: number;
  note: string;
  installed: boolean;
  progress: number | null;
};

export type DictationState = {
  engine: DictationEngine;
  active: DictationProvider | null;
  language: string;
  model: string;
  models: DictationModel[];
  runtime: "installed" | "missing" | "installing";
  keys: Record<"groq" | "openai" | "custom", "env" | "saved" | null>;
  custom: { url: string; model: string };
  error: string | null;
};
