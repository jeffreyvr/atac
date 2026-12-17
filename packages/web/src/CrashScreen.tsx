import { Bug, ChevronRight, RotateCw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, CopyButton, Logo } from "./components/index.ts";
import { hideSplash } from "./splash.ts";
import { crashDetails, logCrash, reportIssueUrl, toCrash, type Crash } from "./crash.ts";

/** Without it, an error while rendering unmounts the whole app and leaves a blank window. */
export class CrashBoundary extends Component<{ children: ReactNode }, { crash: Crash | null }> {
  state = { crash: null as Crash | null };

  static getDerivedStateFromError(error: unknown) {
    return { crash: toCrash(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const crash = toCrash(error, info.componentStack);
    this.setState({ crash });
    logCrash(crash);
  }

  render() {
    if (this.state.crash) hideSplash();
    return this.state.crash ? <CrashScreen crash={this.state.crash} /> : this.props.children;
  }
}

function CrashScreen({ crash }: { crash: Crash }) {
  const details = crashDetails(crash);
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto bg-bg p-6 text-fg">
      <div className="w-full max-w-lg space-y-5">
        <Logo className="size-10" />
        <div className="space-y-2">
          <h1 className="text-lg font-semibold">ATAC ran into a problem</h1>
          <p className="text-sm text-muted">Your projects and tasks are safe. Reload to carry on. If it happens again, please report it so it can be fixed.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={RotateCw} onClick={() => location.reload()}>
            Reload
          </Button>
          <Button icon={Bug} onClick={() => window.open(reportIssueUrl(crash), "_blank", "noopener")}>
            Report an issue
          </Button>
        </div>
        <details className="group rounded-lg border border-border text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-muted hover:text-fg [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" strokeWidth={2} />
            Details
          </summary>
          <div className="relative border-t border-border">
            <CopyButton text={details} label="Copy details" className="absolute top-2 right-2" />
            <pre className="max-h-72 overflow-auto p-3 pr-10 font-mono text-xs whitespace-pre-wrap text-muted">{details}</pre>
          </div>
        </details>
      </div>
    </div>
  );
}
