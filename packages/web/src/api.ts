import type { AgentConfig, AgentInfo, AgentPreset, AuthState, DictationState, FolderListing, GitHubRepo, GitHubState, GitIdentity, HistoryPage, McpToken, McpTokenAccess, Preview, PreviewDomainState, PreviewGitHub, PreviewSharing, ProjectSecret, SkillSource, Profile, Project, SetupCheck, Task, UpdateChannel, UpdateState } from "@atac/shared";

export type Delegated = { delegated: true };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (res.headers.get("content-type")?.includes("json") ? res.json() : res.text()) as Promise<T>;
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T = { ok: true }>(path: string, body: unknown = {}) => request<T>("POST", path, body);
const del = <T = { ok: true }>(path: string) => request<T>("DELETE", path);

export const api = {
  authState: () => get<AuthState>("/api/auth/state"),
  desktopCode: (challenge: string) => post<{ code: string }>("/api/auth/desktop", { challenge }),
  registerOptions: (code: string) => post<{ challengeId: string; options: any }>("/api/auth/register/options", { code }),
  registerVerify: (challengeId: string, response: unknown, deviceName: string) =>
    post("/api/auth/register/verify", { challengeId, response, deviceName }),
  loginOptions: () => post<{ challengeId: string; options: any }>("/api/auth/login/options"),
  loginVerify: (challengeId: string, response: unknown) => post("/api/auth/login/verify", { challengeId, response }),
  logout: () => post("/api/auth/logout"),

  profile: () => get<Profile>("/api/profile"),
  updateProfile: (patch: Partial<Profile>) => post<Profile>("/api/profile", patch),
  update: () => get<UpdateState>("/api/update"),
  checkUpdate: () => post<UpdateState>("/api/update/check"),
  setUpdateChannel: (channel: UpdateChannel) => post<UpdateState>("/api/update/channel", { channel }),
  startUpdate: () => post<UpdateState>("/api/update/start"),
  cancelUpdate: () => post<UpdateState>("/api/update/cancel"),
  setupChecks: () => get<SetupCheck[]>("/api/setup"),
  gitIdentity: () => get<GitIdentity>("/api/git-identity"),
  setGitIdentity: (identity: Pick<GitIdentity, "name" | "email">) => post<GitIdentity>("/api/git-identity", identity),
  github: () => get<GitHubState>("/api/github"),
  setGitHubClientId: (clientId: string) => post<GitHubState>("/api/github/client-id", { clientId }),
  startGitHubSignIn: () => post<GitHubState>("/api/github/device"),
  cancelGitHubSignIn: () => del<GitHubState>("/api/github/device"),
  shareGitHubWithAgents: (on: boolean) => post<GitHubState>("/api/github/agents", { on }),
  disconnectGitHub: () => post<GitHubState>("/api/github/disconnect"),
  githubRepos: () => get<GitHubRepo[]>("/api/github/repos"),
  pushKey: () => get<{ publicKey: string }>("/api/push"),
  subscribePush: (subscription: PushSubscriptionJSON) => post("/api/push", subscription),
  unsubscribePush: (endpoint: string) => post("/api/push/unsubscribe", { endpoint }),
  testPush: () => post("/api/push/test"),
  mcpTokens: () => get<McpToken[]>("/api/mcp-tokens"),
  createMcpToken: (name: string, access: McpTokenAccess) => post<{ token: McpToken; secret: string }>("/api/mcp-tokens", { name, access }),
  revokeMcpToken: (id: string) => del(`/api/mcp-tokens/${id}`),
  skills: () => get<SkillSource[]>("/api/skills"),
  addSkillSource: (source: string) => post<SkillSource[]>("/api/skills", { source }),
  updateSkillSource: (id: string) => post<SkillSource[]>(`/api/skills/${id}/update`),
  removeSkillSource: (id: string) => del<SkillSource[]>(`/api/skills/${id}`),
  setSkillEnabled: (id: string, enabled: boolean, name?: string) => post<SkillSource[]>(`/api/skills/${id}/enabled`, { name, enabled }),
  agents: () => get<AgentInfo[]>("/api/agents"),
  agentPresets: () => get<AgentPreset[]>("/api/agents/presets"),
  addAgent: (input: { preset?: string; name?: string; command?: string }) => post<AgentInfo>("/api/agents", input),
  updateAgent: (id: string, input: { name?: string; command?: string; defaults?: AgentConfig }) => post<AgentInfo>(`/api/agents/${id}`, input),
  probeAgent: (id: string) => post<AgentInfo>(`/api/agents/${id}/probe`),
  setupAgent: (id: string) => post<AgentSetup>(`/api/agents/${id}/setup`),
  upgradeAgent: (id: string) => post<AgentSetup>(`/api/agents/${id}/update`),
  refreshAgent: (id: string) => post<AgentInfo>(`/api/agents/${id}/refresh`),
  removeAgent: (id: string) => del(`/api/agents/${id}`),
  projects: () => get<Project[]>("/api/projects"),
  addProject: (path: string, initGit = false) => post<Project>("/api/projects", { path, initGit }),
  projectsRoot: () => get<{ path: string }>("/api/projects/root"),
  setProjectsRoot: (path: string) => post<{ path: string }>("/api/projects/root", { path }),
  browseFolders: (path?: string) => get<FolderListing>(`/api/projects/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  cloneProject: (url: string) => post<Project>("/api/projects/clone", { url }),
  newProject: (name: string, github: "private" | "public" | null) => post<Project>("/api/projects/new", { name, github }),
  setProjectIcon: (projectId: string, icon: string | null) => post<Project>(`/api/projects/${projectId}/icon`, { icon }),
  fetchProject: (projectId: string) => post(`/api/projects/${projectId}/fetch`),
  forgetProject: (projectId: string) => del(`/api/projects/${projectId}`),
  setupPreview: (projectId: string, agentId: string) => post<Task>(`/api/projects/${projectId}/preview-setup`, { agentId }),
  tasks: () => get<Task[]>("/api/tasks"),
  branches: (projectId: string) => get<{ current: string; branches: { name: string; remote: boolean }[] }>(`/api/projects/${projectId}/branches`),
  createTask: (projectId: string, agentId: string, prompt: string, config: AgentConfig = {}, opts: { start?: boolean; title?: string; baseRef?: string } = {}) =>
    post<Task>("/api/tasks", { projectId, agentId, prompt, config, ...opts }),
  setTaskConfig: (taskId: string, config: AgentConfig) => post<Task>(`/api/tasks/${taskId}/config`, { config }),
  prompt: (taskId: string, text: string, attachments: string[] = []) => post(`/api/tasks/${taskId}/prompt`, { text, attachments }),
  cancel: (taskId: string) => post(`/api/tasks/${taskId}/cancel`),
  sendNow: (taskId: string, id: string) => post(`/api/tasks/${taskId}/sendNow`, { id }),
  unqueue: (taskId: string, id: string) => post<Task>(`/api/tasks/${taskId}/unqueue`, { id }),
  answerPermission: (taskId: string, requestId: string, optionId: string | null) =>
    post(`/api/tasks/${taskId}/permission`, { requestId, optionId }),
  /** `values: null` declines. Empty values are left out, which keeps a saved value or skips a new one. */
  answerSecrets: (taskId: string, requestId: string, values: Record<string, string> | null) => post(`/api/tasks/${taskId}/secrets`, { requestId, values }),
  projectSecrets: (projectId: string) => get<ProjectSecret[]>(`/api/projects/${projectId}/secrets`),
  setProjectSecret: (projectId: string, name: string, value: string) => post<ProjectSecret[]>(`/api/projects/${projectId}/secrets/${encodeURIComponent(name)}`, { value }),
  previewDomain: () => get<PreviewDomainState>("/api/preview-domain"),
  checkPreviewDomain: () => post<PreviewDomainState>("/api/preview-domain", {}),
  previewShares: (taskId: string) => get<PreviewSharing>(`/api/tasks/${taskId}/preview/shares`),
  sharePreview: (taskId: string, hours: number) => post<PreviewSharing>(`/api/tasks/${taskId}/preview/shares`, { hours }),
  revokePreviewShare: (taskId: string, id: string) => del<PreviewSharing>(`/api/tasks/${taskId}/preview/shares/${id}`),
  previewGitHub: (projectId: string) => get<PreviewGitHub>(`/api/projects/${projectId}/preview-github`),
  setPreviewGitHub: (projectId: string, on: boolean) => post<PreviewGitHub>(`/api/projects/${projectId}/preview-github`, { on }),
  removeProjectSecret: (projectId: string, name: string) => del<ProjectSecret[]>(`/api/projects/${projectId}/secrets/${encodeURIComponent(name)}`),
  history: (taskId: string, before: number) => get<HistoryPage>(`/api/tasks/${taskId}/history?before=${before}`),
  diff: (taskId: string) => get<string>(`/api/tasks/${taskId}/diff`),
  revert: (taskId: string, file: string) => post(`/api/tasks/${taskId}/revert`, { file }),
  merge: (taskId: string, push = false, keepOpen = false) => post<{ pushed: boolean } | Delegated>(`/api/tasks/${taskId}/merge`, { push, keepOpen }),
  pushBranch: (taskId: string) => post<{ branch: string } | Delegated>(`/api/tasks/${taskId}/push`),
  openPullRequest: (taskId: string) => post<{ url: string; number: number } | Delegated>(`/api/tasks/${taskId}/pullRequest`),
  discard: (taskId: string) => post(`/api/tasks/${taskId}/discard`),
  archive: (taskId: string, archived: boolean) => post<Task>(`/api/tasks/${taskId}/archive`, { archived }),
  deleteTask: (taskId: string) => del(`/api/tasks/${taskId}`),
  deleteArchived: () => del<{ removed: number }>("/api/tasks/archived"),
  preview: (taskId: string) => get<Preview>(`/api/tasks/${taskId}/preview`),
  startPreview: (taskId: string) => post<Preview>(`/api/tasks/${taskId}/preview/start`),
  stopPreview: (taskId: string) => post<Preview>(`/api/tasks/${taskId}/preview/stop`),
  runTests: (taskId: string) => post<Preview>(`/api/tasks/${taskId}/preview/tests`),
  previewLogs: (taskId: string) => get<string>(`/api/tasks/${taskId}/preview/logs`),
  previewOpenUrl: (taskId: string) => `/api/tasks/${taskId}/preview/open`,
};

export type FileChange = "A" | "M" | "R";
export type FileEntry = { name: string; path: string; type: "dir" | "file"; size: number | null; change?: FileChange };
export type FileContent =
  | { path: string; size: number; kind: "text"; content: string; version: string; change?: FileChange }
  | { path: string; size: number; kind: "binary" | "large"; change?: FileChange };

export const listFiles = (taskId: string, path = "") =>
  request<{ path: string; entries: FileEntry[] }>("GET", `/api/tasks/${taskId}/files/tree?path=${encodeURIComponent(path)}`);
export const listAllFiles = (taskId: string) => request<{ files: string[]; truncated: boolean }>("GET", `/api/tasks/${taskId}/files/list`);
export const readFileContent = (taskId: string, path: string) =>
  request<FileContent>("GET", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`);

export type SavedFile = { path: string; size: number; version: string; change?: FileChange };
export type SaveConflict = { conflict: string; version: string | null };

export async function saveFileContent(taskId: string, path: string, content: string, baseVersion: string | null): Promise<SavedFile | SaveConflict> {
  const res = await fetch(`/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content, baseVersion }),
  });
  const data = (await res.json().catch(() => null)) as (SavedFile & { error?: string; version?: string | null }) | null;
  if (res.status === 409) return { conflict: data?.error ?? "The file changed on disk", version: data?.version ?? null };
  if (!res.ok || !data) throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status);
  return data;
}

type TerminalInfo = import("@atac/shared").TerminalInfo;
/** A server terminal that installs an agent's CLI and signs in to it. */
export type AgentSetup = { scope: string; terminal: TerminalInfo };
export const listTerminals = (taskId: string) => request<TerminalInfo[]>("GET", `/api/tasks/${taskId}/terminals`);
export const createTerminal = (taskId: string, first = false) => request<TerminalInfo>("POST", `/api/tasks/${taskId}/terminals`, { first });
export const closeTerminal = (taskId: string, termId: string) => request<{ ok: true }>("DELETE", `/api/tasks/${taskId}/terminals/${termId}`);

export type Upload = { path: string; relPath: string; name: string; size: number; type: string };

export function uploadFile(taskId: string, file: File, onProgress?: (fraction: number) => void): Promise<Upload> {
  // fetch cannot report upload progress, so this uses XMLHttpRequest.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/tasks/${taskId}/uploads`);
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      const data = xhr.response as (Upload & { error?: string }) | null;
      if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
      else reject(new ApiError(data?.error ?? `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("Upload failed. Check your connection.", 0));
    xhr.send(file);
  });
}

export const uploadUrl = (taskId: string, relPath: string) => `/api/tasks/${taskId}/uploads/${relPath.split("/").pop()}`;

export const rawFileUrl = (taskId: string, path: string) => `/api/tasks/${taskId}/files/raw?path=${encodeURIComponent(path)}`;

export const deletePath = (taskId: string, path: string) =>
  request<{ ok: true }>("DELETE", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`);

export const movePath = (taskId: string, path: string, to: string) =>
  request<{ path: string }>("PATCH", `/api/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`, { to });

export const dictation = {
  state: () => get<DictationState>("/api/dictation"),
  update: (patch: Record<string, unknown>) => post<DictationState>("/api/dictation", patch),
  install: (model: string) => post<DictationState>(`/api/dictation/models/${model}`),
  remove: (model: string) => del<DictationState>(`/api/dictation/models/${model}`),
  warmUp: () => post("/api/dictation/warm-up"),
  async transcribe(wav: Blob): Promise<string> {
    const res = await fetch("/api/dictation/transcribe", { method: "POST", credentials: "same-origin", headers: { "content-type": "audio/wav" }, body: wav });
    const data = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
    if (!res.ok) throw new ApiError(data?.error ?? `Transcription failed (${res.status})`, res.status);
    return data?.text ?? "";
  },
};
