import type { AgentInfo, AgentPreset } from "@atac/shared";
import { ArrowLeft, Bot, Check, Download, LoaderCircle, LogIn, Pencil, Plus, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, closeTerminal, type AgentSetup } from "./api.ts";
import type { AppData } from "./App.tsx";
import { AgentOptions, Alert, Button, errorMessage, IconButton, Input } from "./components/index.ts";
import { navigate } from "./router.ts";
import { TerminalView } from "./TerminalPanel.tsx";

export function ModelsSettings({ app }: { app: AppData }) {
  const [presets, setPresets] = useState<AgentPreset[]>([]);
  const [probing, setProbing] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [setups, setSetups] = useState<Record<string, AgentSetup>>({});

  const loadPresets = () => api.agentPresets().then(setPresets);
  useEffect(() => void loadPresets(), []);

  async function startSetup(id: string) {
    setErrors(({ [id]: _, ...rest }) => rest);
    try {
      const setup = await api.setupAgent(id);
      setSetups((x) => ({ ...x, [id]: setup }));
    } catch (e) {
      setErrors((x) => ({ ...x, [id]: errorMessage(e) }));
    }
  }

  async function finishSetup(id: string) {
    const setup = setups[id];
    setSetups(({ [id]: _, ...rest }) => rest);
    if (setup) void closeTerminal(setup.scope, setup.terminal.id).catch(() => {});
    const agent = await api.refreshAgent(id).catch(() => null);
    void loadPresets();
    if (agent?.command) void probe(id);
  }

  async function probe(id: string) {
    setProbing((s) => new Set(s).add(id));
    setErrors(({ [id]: _, ...rest }) => rest);
    try {
      await api.probeAgent(id);
    } catch (e) {
      setErrors((x) => ({ ...x, [id]: errorMessage(e) }));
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
    const preset = presets.find((p) => p.id === input.preset);
    if (preset?.setup && !preset.installed) void startSetup(agent.id);
    else if (agent.command) void probe(agent.id);
  }

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        {app.agents.map((a) => (
          <AgentCard
            key={a.id}
            agent={a}
            preset={presets.find((p) => p.id === a.preset)}
            probing={probing.has(a.id)}
            error={errors[a.id]}
            onProbe={() => probe(a.id)}
            setup={setups[a.id]}
            onSetup={() => startSetup(a.id)}
            onSetupDone={() => finishSetup(a.id)}
          />
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="px-1 text-xs font-medium text-subtle">Add an agent</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {presets.map((p) => (
            <PresetCard key={p.id} preset={p} added={app.agents.some((a) => a.preset === p.id)} onAdd={() => add({ preset: p.id })} />
          ))}
        </div>
        <CustomAgent onAdd={(name, command) => add({ name, command })} />
      </section>
    </div>
  );
}

function AgentCard({
  agent,
  preset,
  probing,
  error,
  onProbe,
  setup,
  onSetup,
  onSetupDone,
}: {
  agent: AgentInfo;
  preset?: AgentPreset;
  probing: boolean;
  error?: string;
  onProbe(): void;
  setup?: AgentSetup;
  onSetup(): void;
  onSetupDone(): void;
}) {
  const [editing, setEditing] = useState(false);
  const [actionError, setActionError] = useState("");

  async function act(fn: () => Promise<unknown>) {
    setActionError("");
    try {
      await fn();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  const viaNpx = agent.command?.[0] === "npx";
  const needsSetup = !agent.customCommand && (!agent.command || viaNpx);
  return (
    <div className="space-y-4 rounded-xl border border-border bg-elevated p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-hover text-muted">
          <Bot className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{agent.name}</div>
          <div className="truncate font-mono text-xs text-subtle">{agent.command?.join(" ") ?? "Not installed"}</div>
        </div>
        {preset?.setup && !setup && !needsSetup && <IconButton icon={LogIn} label="Sign in again" size="sm" onClick={onSetup} />}
        <IconButton icon={Pencil} label="Edit" size="sm" onClick={() => setEditing((e) => !e)} />
        <IconButton icon={Trash2} label="Remove" size="sm" variant="danger" onClick={() => act(() => api.removeAgent(agent.id))} />
      </div>

      {editing && <EditAgent agent={agent} onDone={() => setEditing(false)} />}
      {setup ? (
        <SetupTerminal agent={agent} setup={setup} onDone={onSetupDone} />
      ) : (
        needsSetup &&
        preset && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-hover px-3 py-2.5">
            <p className="min-w-0 flex-1 text-sm text-muted">
              {!agent.command ? `${agent.name} is not installed on this server.` : `${agent.name} is not installed, so ATAC runs it with npx.`}{" "}
              {preset.setup ? "Set it up to install it and sign in." : preset.install}
            </p>
            {preset.setup && (
              <Button size="sm" variant="primary" icon={Download} onClick={onSetup}>
                Set up
              </Button>
            )}
          </div>
        )
      )}

      {agent.command && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-subtle">Defaults for new tasks</span>
            <Button
              size="sm"
              variant="ghost"
              icon={probing ? LoaderCircle : RefreshCw}
              disabled={probing}
              onClick={onProbe}
              className={probing ? "[&>svg]:animate-spin" : ""}
            >
              {probing ? "Starting agent" : agent.options ? "Refresh options" : "Detect options"}
            </Button>
          </div>
          {agent.options?.length ? (
            <div className="flex flex-wrap gap-1 rounded-xl border border-border p-1">
              <AgentOptions options={agent.options} value={agent.defaults} onChange={(defaults) => act(() => api.updateAgent(agent.id, { defaults }))} />
            </div>
          ) : (
            <p className="text-sm text-muted">{agent.options ? "This agent has no options to set." : "Start the agent once to see its models and reasoning levels."}</p>
          )}
        </div>
      )}
      <Alert>{error || actionError}</Alert>
    </div>
  );
}

function SetupTerminal({ agent, setup, onDone }: { agent: AgentInfo; setup: AgentSetup; onDone(): void }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-subtle">Installing and signing in to {agent.name}. Follow the steps in the terminal.</span>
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

function EditAgent({ agent, onDone }: { agent: AgentInfo; onDone(): void }) {
  const [name, setName] = useState(agent.name);
  const [command, setCommand] = useState(agent.customCommand ? agent.command!.join(" ") : "");
  const [error, setError] = useState("");
  return (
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
      <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" placeholder="Name" />
      <Input
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        aria-label="Command"
        placeholder={agent.preset ? "Leave empty to use the preset's command" : "grok agent stdio"}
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
  );
}

function PresetCard({ preset, added, onAdd }: { preset: AgentPreset; added: boolean; onAdd(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const availability = preset.installed ? "Installed" : preset.command ? "Runs with npx" : "Not installed";
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{preset.name}</span>
          <span className={`text-xs ${preset.installed ? "text-muted" : "text-subtle"}`}>{availability}</span>
        </div>
        <p className="mt-0.5 text-xs text-muted">{preset.description}</p>
      </div>
      <Button
        size="sm"
        variant={added ? "ghost" : "outline"}
        icon={preset.installed || !preset.command ? Plus : Download}
        disabled={busy}
        className="self-start"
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
        {added ? "Add another" : "Add"}
      </Button>
      <Alert>{error}</Alert>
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
