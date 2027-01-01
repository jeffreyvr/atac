import type { AgentConfig, AgentInfo, AgentPreset } from "@atac/shared";
import { Check, Download, Ellipsis, LogIn, Pencil, Plus, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, closeTerminal, type AgentSetup } from "./api.ts";
import type { AppData } from "./App.tsx";
import { AgentLogo, AgentOptions, Alert, Button, errorMessage, IconButton, Input, Loader, Menu, MenuItem, MenuSeparator } from "./components/index.ts";
import { TerminalView } from "./TerminalPanel.tsx";

type SetupKind = "setup" | "update";

export function ModelsSettings({ app }: { app: AppData }) {
  const [presets, setPresets] = useState<AgentPreset[] | null>(null);
  const [probing, setProbing] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [setups, setSetups] = useState<Record<string, { kind: SetupKind; setup: AgentSetup }>>({});

  const loadPresets = () => api.agentPresets().then(setPresets);
  useEffect(() => void loadPresets(), []);

  const setError = (id: string, message: string) => setErrors(({ [id]: _, ...rest }) => (message ? { ...rest, [id]: message } : rest));

  async function startSetup(id: string, kind: SetupKind = "setup") {
    setError(id, "");
    try {
      const setup = await (kind === "update" ? api.upgradeAgent(id) : api.setupAgent(id));
      setSetups((x) => ({ ...x, [id]: { kind, setup } }));
    } catch (e) {
      setError(id, errorMessage(e));
    }
  }

  async function finishSetup(id: string) {
    const setup = setups[id]?.setup;
    setSetups(({ [id]: _, ...rest }) => rest);
    if (setup) void closeTerminal(setup.scope, setup.terminal.id).catch(() => {});
    const agent = await api.refreshAgent(id).catch(() => null);
    void loadPresets();
    if (agent?.command) void probe(id);
  }

  async function probe(id: string) {
    setProbing((s) => new Set(s).add(id));
    setError(id, "");
    try {
      await api.probeAgent(id);
    } catch (e) {
      setError(id, errorMessage(e));
    } finally {
      setProbing((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
  }

  async function add(input: { preset?: string; name?: string; command?: string }) {
    const agent = await api.addAgent(input);
    await app.reload();
    const preset = presets?.find((p) => p.id === input.preset);
    if (preset?.setup && !preset.installed) void startSetup(agent.id);
    else if (agent.command) void probe(agent.id);
  }

  const available = (presets ?? []).filter((p) => !app.agents.some((a) => a.preset === p.id));
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border rounded-xl border border-border">
        {app.agents.map((a) => {
          const preset = presets?.find((p) => p.id === a.preset);
          return (
            <AgentRow
              key={a.id}
              agent={a}
              preset={preset}
              unsupported={!!a.preset && !!presets && !preset && !a.customCommand}
              probing={probing.has(a.id)}
              error={errors[a.id]}
              onError={(message) => setError(a.id, message)}
              onProbe={() => probe(a.id)}
              onAddAnother={() => add({ preset: a.preset! })}
              setup={setups[a.id]?.setup}
              setupKind={setups[a.id]?.kind}
              onSetup={() => startSetup(a.id)}
              onUpdate={() => startSetup(a.id, "update")}
              onSetupDone={() => finishSetup(a.id)}
            />
          );
        })}
        {available.map((p) => (
          <PresetRow key={p.id} preset={p} onAdd={() => add({ preset: p.id })} />
        ))}
      </ul>
      <CustomAgent onAdd={(name, command) => add({ name, command })} />
    </div>
  );
}

function Row({ logo, title, detail, mono, children }: { logo: ReactNode; title: string; detail: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-2.5 pr-2 pl-3">
      {logo}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title}</div>
        <div className={`truncate text-xs text-muted ${mono ? "font-mono" : ""}`}>{detail}</div>
      </div>
      {children}
    </div>
  );
}

function Status({ children, busy }: { children: ReactNode; busy?: boolean }) {
  return (
    <span role="status" className="inline-flex shrink-0 items-center gap-1.5 px-1 text-xs font-medium whitespace-nowrap text-muted">
      {busy && <Loader className="size-3.5" />}
      {children}
    </span>
  );
}

function AgentRow({
  agent,
  preset,
  unsupported,
  probing,
  error,
  onError,
  onProbe,
  onAddAnother,
  setup,
  setupKind,
  onSetup,
  onUpdate,
  onSetupDone,
}: {
  agent: AgentInfo;
  preset?: AgentPreset;
  unsupported: boolean;
  probing: boolean;
  error?: string;
  onError(message: string): void;
  onProbe(): void;
  onAddAnother(): Promise<void>;
  setup?: AgentSetup;
  setupKind?: SetupKind;
  onSetup(): void;
  onUpdate(): void;
  onSetupDone(): void;
}) {
  const [editing, setEditing] = useState(false);

  async function act(fn: () => Promise<unknown>) {
    onError("");
    try {
      await fn();
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  const needsSetup = !unsupported && !agent.customCommand && (!agent.command || agent.command[0] === "npx");
  const detail = unsupported
    ? "ATAC no longer supports this agent. Remove it, then add another."
    : agent.customCommand
      ? agent.command!.join(" ")
      : (preset?.description ?? "");

  let status: ReactNode;
  if (setup) status = <Status busy>{setupKind === "update" ? "Updating" : "Setting up"}</Status>;
  else if (unsupported) status = <Status>Unsupported</Status>;
  else if (needsSetup && preset?.setup)
    status = (
      <Button size="sm" variant="primary" icon={Download} onClick={onSetup}>
        Set up
      </Button>
    );
  else if (needsSetup) status = <Status>Not installed</Status>;
  else if (probing) status = <Status busy>Starting</Status>;
  else status = <Status>Ready</Status>;

  return (
    <li>
      <Row logo={<AgentLogo preset={agent.preset} />} title={agent.name} detail={detail} mono={agent.customCommand}>
        {status}
        <Menu trigger={({ toggle }) => <IconButton icon={Ellipsis} label={`${agent.name} actions`} size="sm" onClick={toggle} />}>
          {(close) => (
            <>
              {!unsupported && (
                <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setEditing((e) => !e))}>
                  {editing ? "Close editor" : "Edit"}
                </MenuItem>
              )}
              {preset?.setup && !needsSetup && !setup && (
                <MenuItem icon={<LogIn className="size-4" />} onClick={() => (close(), onSetup())}>
                  Sign in
                </MenuItem>
              )}
              {preset?.update && !needsSetup && !setup && (
                <MenuItem icon={<RefreshCw className="size-4" />} onClick={() => (close(), onUpdate())}>
                  Update
                </MenuItem>
              )}
              {preset && (
                <MenuItem icon={<Plus className="size-4" />} onClick={() => (close(), void act(onAddAnother))}>
                  Add another
                </MenuItem>
              )}
              {!unsupported && <MenuSeparator />}
              <MenuItem icon={<Trash2 className="size-4" />} danger onClick={() => (close(), void act(() => api.removeAgent(agent.id)))}>
                Remove
              </MenuItem>
            </>
          )}
        </Menu>
      </Row>
      {(setup || editing || error) && (
        <div className="space-y-3 px-3 pb-3">
          {setup && <SetupTerminal agent={agent} setup={setup} kind={setupKind} onDone={onSetupDone} />}
          {editing && (
            <EditAgent
              agent={agent}
              probing={probing}
              onProbe={onProbe}
              onDefaults={(defaults) => act(() => api.updateAgent(agent.id, { defaults }))}
              onDone={() => setEditing(false)}
            />
          )}
          <Alert>{error}</Alert>
        </div>
      )}
    </li>
  );
}

function PresetRow({ preset, onAdd }: { preset: AgentPreset; onAdd(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <li>
      <Row logo={<AgentLogo preset={preset.id} />} title={preset.name} detail={preset.description}>
        <Button
          size="sm"
          variant="outline"
          icon={busy ? Loader : Plus}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await onAdd();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          Add
        </Button>
      </Row>
      {error && (
        <div className="px-3 pb-3">
          <Alert>{error}</Alert>
        </div>
      )}
    </li>
  );
}

function SetupTerminal({ agent, setup, kind, onDone }: { agent: AgentInfo; setup: AgentSetup; kind?: SetupKind; onDone(): void }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-subtle">{kind === "update" ? `Updating ${agent.name}. Choose Done when it finishes.` : `Installing and signing in to ${agent.name}. Follow the steps in the terminal.`}</span>
        <Button size="sm" variant="primary" icon={Check} onClick={onDone}>
          Done
        </Button>
      </div>
      <div className="flex h-96 flex-col overflow-hidden rounded-xl border border-border bg-bg">
        <TerminalView taskId={setup.scope} termId={setup.terminal.id} uploads={false} onRemoved={onDone} onClose={onDone} />
      </div>
    </div>
  );
}

function EditAgent({
  agent,
  probing,
  onProbe,
  onDefaults,
  onDone,
}: {
  agent: AgentInfo;
  probing: boolean;
  onProbe(): void;
  onDefaults(defaults: AgentConfig): void;
  onDone(): void;
}) {
  const [name, setName] = useState(agent.name);
  const [command, setCommand] = useState(agent.customCommand ? agent.command!.join(" ") : "");
  const [error, setError] = useState("");
  return (
    <div className="space-y-4 rounded-xl border border-border bg-elevated p-3">
      {agent.command && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-subtle">Defaults for new tasks</span>
            <Button size="sm" variant="ghost" icon={probing ? Loader : RefreshCw} disabled={probing} onClick={onProbe}>
              {probing ? "Starting agent" : agent.options ? "Refresh options" : "Detect options"}
            </Button>
          </div>
          {agent.options?.length ? (
            <div className="flex flex-wrap gap-1 rounded-xl border border-border p-1">
              <AgentOptions options={agent.options} value={agent.defaults} onChange={onDefaults} />
            </div>
          ) : (
            <p className="text-sm text-muted">{agent.options ? "This agent has no options to set." : "Start the agent once to see its models and reasoning levels."}</p>
          )}
        </div>
      )}
      <form
        className="space-y-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          try {
            await api.updateAgent(agent.id, { name, command });
            onDone();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <div className="text-xs font-medium text-subtle">Name and command</div>
        <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" placeholder="Name" />
        <Input
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          aria-label="Command"
          placeholder={agent.preset ? (agent.command?.join(" ") ?? "Leave empty to use the preset's command") : "grok agent stdio"}
          className="font-mono"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" icon={Check}>
            Save
          </Button>
        </div>
        <Alert>{error}</Alert>
      </form>
    </div>
  );
}

function CustomAgent({ onAdd }: { onAdd(name: string, command: string): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [error, setError] = useState("");
  if (!open)
    return (
      <Button variant="ghost" size="sm" icon={SquareTerminal} onClick={() => setOpen(true)}>
        Add a custom command
      </Button>
    );
  return (
    <form
      className="space-y-3 rounded-xl border border-border bg-elevated p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try {
          await onAdd(name, command);
          setName("");
          setCommand("");
          setOpen(false);
        } catch (err) {
          setError(errorMessage(err));
        }
      }}
    >
      <p className="text-sm text-muted">Any agent that speaks the Agent Client Protocol over stdio works.</p>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name" autoFocus />
      <Input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="my-agent --acp" aria-label="Command" className="font-mono" />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" icon={Plus} disabled={!name.trim() || !command.trim()}>
          Add agent
        </Button>
      </div>
      <Alert>{error}</Alert>
    </form>
  );
}
