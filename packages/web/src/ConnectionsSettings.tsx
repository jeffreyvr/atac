import type { McpToken, McpTokenAccess } from "@atac/shared";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, CopyButton, errorMessage, IconButton, Input, Select } from "./components/index.ts";
import { Row } from "./Settings.tsx";

const ACCESS: { value: McpTokenAccess; label: string }[] = [
  { value: "write", label: "Start and message threads" },
  { value: "read", label: "Read only" },
];

const when = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function ConnectionsSettings() {
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<McpTokenAccess>("write");
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [error, setError] = useState("");
  const url = `${location.origin}/mcp`;

  useEffect(() => {
    api.mcpTokens().then(setTokens, (e) => setError(errorMessage(e)));
  }, []);

  async function create() {
    setError("");
    try {
      const { token, secret } = await api.createMcpToken(name, access);
      setTokens((list) => [...(list ?? []), token]);
      setCreated({ name: token.name, secret });
      setName("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function revoke(token: McpToken) {
    setError("");
    try {
      await api.revokeMcpToken(token.id);
      setTokens((list) => list?.filter((t) => t.id !== token.id) ?? null);
      if (created?.name === token.name) setCreated(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const snippet = created && JSON.stringify({ mcpServers: { atac: { url, headers: { Authorization: `Bearer ${created.secret}` } } } }, null, 2);

  return (
    <div className="space-y-8">
      <div className="divide-y divide-border">
        <Row title="Server address" description="Give this to the assistant as a remote MCP server, with one token per assistant." stackOnPhone>
          <div className="flex items-center gap-1">
            <span className="truncate text-sm">{url}</span>
            <CopyButton text={url} label="Copy address" />
          </div>
        </Row>
        <form
          className="flex flex-col gap-2 py-4 last:pb-0 sm:flex-row sm:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <Input value={name} maxLength={60} placeholder="Name, such as Grok" aria-label="Connection name" className="sm:flex-1" onChange={(e) => setName(e.target.value)} />
          <Select aria-label="Access" value={access} options={ACCESS} onChange={(e) => setAccess(e.target.value as McpTokenAccess)} />
          <Button type="submit" variant="outline" size="sm" icon={Plus} disabled={!name.trim()}>
            Create token
          </Button>
        </form>
      </div>

      {created && snippet && (
        <div className="space-y-3 rounded-xl border border-border p-4">
          <div className="text-sm font-medium">Token for {created.name}</div>
          <p className="text-sm text-muted">Copy it now; ATAC keeps only a fingerprint and can't show it again. Most MCP clients take a config like this:</p>
          <div className="relative rounded-md bg-surface">
            <pre className="overflow-x-auto p-3 pr-10 font-mono text-xs">{snippet}</pre>
            <CopyButton text={snippet} label="Copy config" className="absolute top-1.5 right-1.5" />
          </div>
          <div className="flex items-center gap-1">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{created.secret}</code>
            <CopyButton text={created.secret} label="Copy token" />
          </div>
        </div>
      )}

      {tokens && tokens.length > 0 && (
        <div className="divide-y divide-border">
          {tokens.map((t) => (
            <div key={t.id} className="flex items-center gap-3 py-3 first:pt-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{t.name}</div>
                <div className="truncate text-sm text-muted">
                  {ACCESS.find((a) => a.value === t.access)?.label} · Created {when(t.createdAt)} · {t.lastUsedAt ? `Last used ${when(t.lastUsedAt)}` : "Never used"}
                </div>
              </div>
              <IconButton icon={Trash2} label={`Revoke ${t.name}`} size="sm" variant="danger" onClick={() => void revoke(t)} />
            </div>
          ))}
        </div>
      )}

      <Alert>{error}</Alert>
    </div>
  );
}
