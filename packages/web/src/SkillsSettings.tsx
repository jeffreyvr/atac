import type { SkillSource } from "@atac/shared";
import { ChevronRight, Plus, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage, IconButton, Input, Switch } from "./components/index.ts";

const when = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function SkillsSettings() {
  const [sources, setSources] = useState<SkillSource[] | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api.skills().then(setSources, (e) => setError(errorMessage(e)));
  }, []);

  async function run(key: string, action: () => Promise<SkillSource[]>) {
    setError("");
    setBusy(key);
    try {
      setSources(await action());
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-8">
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run("add", () => api.addSkillSource(input))) setInput("");
        }}
      >
        <Input value={input} placeholder="owner/repo or a GitHub URL" aria-label="Skill source" className="sm:flex-1" onChange={(e) => setInput(e.target.value)} />
        <Button type="submit" variant="outline" size="sm" icon={Plus} disabled={!input.trim() || busy !== null}>
          {busy === "add" ? "Adding…" : "Add skills"}
        </Button>
      </form>

      <Alert>{error}</Alert>

      {sources && sources.length === 0 && (
        <p className="text-sm text-muted">
          No skills yet. Try <code className="font-mono text-xs">michael-denyer/pstack-claude</code> or <code className="font-mono text-xs">anthropics/skills</code>.
        </p>
      )}

      {sources && sources.length > 0 && (
        <div className="divide-y divide-border">
          {sources.map((s) => (
            <Source key={s.id} source={s} busy={busy} run={run} />
          ))}
        </div>
      )}
    </div>
  );
}

function Source({ source: s, busy, run }: { source: SkillSource; busy: string | null; run: (key: string, action: () => Promise<SkillSource[]>) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const on = s.skills.filter((k) => k.enabled).length;
  const conflicts = s.skills.filter((k) => k.enabled && k.conflict).length;
  return (
    <div className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-start gap-1.5 text-left">
          <ChevronRight className={`mt-0.5 size-4 shrink-0 text-muted transition-transform ${open ? "rotate-90" : ""}`} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{s.label}</span>
            <span className="block truncate text-sm text-muted">
              {on} of {s.skills.length} skills on · {s.commit ? `${s.commit}, ` : ""}updated {when(s.updatedAt)}
            </span>
          </span>
        </button>
        <Switch label={`All skills from ${s.label}`} checked={on > 0} disabled={busy !== null} onChange={(v) => void run(s.id, () => api.setSkillEnabled(s.id, v))} />
        <IconButton icon={RefreshCw} label={`Update ${s.label}`} size="sm" disabled={busy !== null} className={busy === `update-${s.id}` ? "animate-spin" : ""} onClick={() => void run(`update-${s.id}`, () => api.updateSkillSource(s.id))} />
        <IconButton icon={Trash2} label={`Remove ${s.label}`} size="sm" variant="danger" disabled={busy !== null} onClick={() => void run(s.id, () => api.removeSkillSource(s.id))} />
      </div>

      {(s.claudeOnly.length > 0 || conflicts > 0) && (
        <div className="mt-2 space-y-1 pl-5.5 text-xs text-muted">
          {s.claudeOnly.length > 0 && (
            <p>
              Its {s.claudeOnly.join(" and ")} only work in Claude Code. For those, run <code className="font-mono">/plugin</code> in a Claude task.
            </p>
          )}
          {conflicts > 0 && (
            <p className="flex items-center gap-1 text-warning">
              <TriangleAlert className="size-3.5" />
              {conflicts === 1 ? "1 skill isn't linked everywhere" : `${conflicts} skills aren't linked everywhere`}: another skill has the name.
            </p>
          )}
        </div>
      )}

      {open && (
        <div className="mt-3 divide-y divide-border rounded-lg border border-border">
          {s.skills.map((k) => (
            <div key={k.name} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-xs">{k.name}</div>
                {k.description && <div className="line-clamp-2 text-xs text-muted">{k.description}</div>}
                {k.enabled && k.conflict && <div className="text-xs text-warning">Not linked: {k.conflict} is in the way</div>}
              </div>
              <Switch label={k.name} checked={k.enabled} disabled={busy !== null} onChange={(v) => void run(s.id, () => api.setSkillEnabled(s.id, v, k.name))} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
