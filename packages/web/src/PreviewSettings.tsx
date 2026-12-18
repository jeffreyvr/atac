import type { PreviewDomainState } from "@atac/shared";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Alert, Button, errorMessage } from "./components/index.ts";
import { Row } from "./Settings.tsx";

function describe(s: PreviewDomainState) {
  if (s.source === "flag") return `Set with --preview-domain or ATAC_PREVIEW_DOMAIN. Previews get addresses such as https://<task>.${s.domain}.`;
  if (s.source === "detected") return `Found under ATAC's own domain. Requests over https to *.${s.domain} reach this ATAC. Previews get addresses such as https://<task>.${s.domain}.`;
  if (s.candidate) return `None yet. ATAC checks *.${s.candidate} under its own domain. It uses that domain once requests over https to it reach this ATAC.`;
  return "None. Without one, previews open only on your own devices and can't be shared.";
}

export function PreviewSettings() {
  const [state, setState] = useState<PreviewDomainState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => void api.previewDomain().then(setState, (e) => setError(errorMessage(e))), []);

  async function check() {
    setBusy(true);
    setError("");
    try {
      setState(await api.checkPreviewDomain());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Row title="Preview domain" description={state ? describe(state) : undefined} stackOnPhone>
        {state?.domain ? (
          <code className="font-mono text-[13px]">*.{state.domain}</code>
        ) : (
          state?.candidate && (
            <Button variant="outline" icon={RefreshCw} disabled={busy} onClick={check}>
              {busy ? "Checking" : "Check again"}
            </Button>
          )
        )}
      </Row>
      {state?.problem && <Alert tone={state.domain ? "warning" : "info"}>{state.problem}</Alert>}
      <Alert>{error}</Alert>
    </div>
  );
}
