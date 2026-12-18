import type { Task, TerminalClientMessage, TerminalInfo, TerminalServerMessage } from "@atac/shared";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { closeTerminal, createTerminal, listTerminals, uploadFile } from "./api.ts";
import { Alert, Button, copyText, DropOverlay, errorMessage, Pill, TerminalKeys, TerminalTabs, type TerminalKey } from "./components/index.ts";
import { navigate } from "./router.ts";
import { useConnected } from "./socket.ts";
import { textScale, useTheme } from "./theme.ts";

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

const FONT = '"JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, monospace';

type Status = { kind: "connecting" | "open" | "reconnecting" | "closed" } | { kind: "exited"; code: number | null };

const readTerm = (taskId: string) => new URLSearchParams(location.search).get("term") ?? sessionStorage.getItem(`atac.term.${taskId}`) ?? "";

export function TerminalPanel({ task }: { task: Task }) {
  const closed = task.status === "merged" || task.status === "discarded";
  const [terms, setTerms] = useState<TerminalInfo[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(() => readTerm(task.id));
  const attach = useRef<() => void>(() => {});
  const [touch] = useState(() => matchMedia("(pointer: coarse)").matches);

  useEffect(() => {
    const onPop = () => setSelected(readTerm(task.id));
    onPop();
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, [task.id]);

  const select = useCallback(
    (id: string) => {
      sessionStorage.setItem(`atac.term.${task.id}`, id);
      navigate(`/t/${task.id}/terminal?term=${id}`, true);
    },
    [task.id],
  );

  useEffect(() => {
    if (closed) return;
    let stopped = false;
    const load = () =>
      listTerminals(task.id)
        .then(async (list) => {
          if (stopped) return;
          if (!list.length) list = [await createTerminal(task.id, true)];
          if (!stopped) setTerms(list), setError("");
        })
        .catch((e) => !stopped && setError(errorMessage(e)));
    void load();
    const timer = setInterval(() => document.visibilityState === "visible" && void load(), 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [task.id, closed]);

  const current = terms?.find((t) => t.id === selected) ?? terms?.[0];
  useEffect(() => {
    if (current && current.id !== selected) select(current.id);
  }, [current, selected, select]);

  async function add() {
    try {
      const t = await createTerminal(task.id);
      setTerms((prev) => [...(prev ?? []), t]);
      select(t.id);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const removed = useCallback(
    (id: string) => {
      setTerms((prev) => {
        if (!prev) return prev;
        const i = prev.findIndex((t) => t.id === id);
        const next = prev.filter((t) => t.id !== id);
        if (id === readTerm(task.id) && next.length) select(next[Math.min(i, next.length - 1)]!.id);
        if (!next.length) void createTerminal(task.id, true).then((t) => (setTerms((p) => (p?.length ? p : [t])), select(t.id)), (e) => setError(errorMessage(e)));
        return next;
      });
    },
    [task.id, select],
  );

  async function close(id: string) {
    removed(id);
    await closeTerminal(task.id, id).catch((e) => setError(errorMessage(e)));
  }

  if (closed)
    return (
      <div className="p-4 sm:p-6">
        <Alert tone="info">This task is closed, so its terminal is gone.</Alert>
      </div>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg">
      <TerminalTabs tabs={terms ?? []} value={current?.id} onSelect={select} onClose={(id) => void close(id)} onAdd={() => void add()} onAttach={touch ? undefined : () => attach.current()} />
      {error && (
        <div className="px-3 pt-2 sm:px-5">
          <Alert>{error}</Alert>
        </div>
      )}
      {current && <TerminalView key={current.id} taskId={task.id} termId={current.id} attachRef={attach} onRemoved={removed} onClose={(id) => void close(id)} />}
    </div>
  );
}

/** One shell. `taskId` is the task, or another terminal scope such as agent setup, which has no uploads. */
export function TerminalView({
  taskId,
  termId,
  attachRef = { current: () => {} },
  onRemoved,
  onClose,
  uploads = true,
}: {
  taskId: string;
  termId: string;
  attachRef?: { current: () => void };
  onRemoved(id: string): void;
  onClose(id: string): void;
  uploads?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const send = useRef<(msg: TerminalClientMessage) => void>(() => {});
  const inputRef = useRef<(data: string) => void>(() => {});
  const pasteRef = useRef<(text: string, after?: string) => boolean>(() => false);
  const picker = useRef<HTMLInputElement>(null);
  attachRef.current = () => picker.current?.click();
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  const [ctrl, setCtrl] = useState(false);
  const ctrlRef = useRef(false);
  const [touch] = useState(() => matchMedia("(pointer: coarse)").matches);
  const [theme] = useTheme();
  const appConnected = useConnected();
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;

  const setSticky = (on: boolean) => {
    ctrlRef.current = on;
    setCtrl(on);
  };

  useEffect(() => {
    if (!host.current) return;
    const el = host.current;
    const t = new Terminal({
      fontFamily: FONT,
      fontSize: Math.round(13 * textScale()),
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      theme: readTheme(),
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    fitRef.current = fit;
    // The addon's default opens a blank window and then sets its address, which the Mac app can't hand to the browser.
    t.loadAddon(new WebLinksAddon((_, uri) => window.open(uri, "_blank", "noopener")));
    term.current = t;

    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let ended = false;
    /**
     * True while xterm parses replayed output. The shell's startup queries (cursor position,
     * colors, device attributes) are in that output; answering them again would type the
     * answers into the prompt, so replies are dropped until the replay is parsed.
     */
    let replaying = false;
    let replayNext = false;
    const encoder = new TextEncoder();

    const connect = () => {
      clearTimeout(timer);
      if (stopped || ws) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const sock = new WebSocket(`${proto}://${location.host}/ws/terminal?task=${taskId}&term=${termId}&cols=${t.cols}&rows=${t.rows}`);
      sock.binaryType = "arraybuffer";
      ws = sock;
      sock.onmessage = (e) => {
        if (typeof e.data !== "string") {
          if (!replayNext) return t.write(new Uint8Array(e.data as ArrayBuffer));
          replayNext = false;
          replaying = true;
          return t.write(new Uint8Array(e.data as ArrayBuffer), () => (replaying = false));
        }
        const msg = JSON.parse(e.data) as TerminalServerMessage;
        if (msg.type === "attached") {
          retry = 0;
          ended = false;
          t.reset();
          replayNext = msg.replay;
          setStatus({ kind: "open" });
        } else if (msg.reason === "exited") {
          ended = true;
          setStatus({ kind: "exited", code: msg.code });
        } else if (msg.reason === "removed") {
          ended = true;
          onRemovedRef.current(termId);
        } else if (msg.reason === "closed") {
          ended = true;
          setStatus({ kind: "closed" });
        }
      };
      sock.onclose = () => {
        if (ws !== sock) return;
        ws = null;
        if (stopped || ended) return;
        setStatus({ kind: "reconnecting" });
        timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
      };
    };
    send.current = (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

    const input = (data: string) => {
      if (replaying) return;
      if (ctrlRef.current) {
        data = withCtrl(data);
        setSticky(false);
      }
      if (ws?.readyState === WebSocket.OPEN) ws.send(encoder.encode(data));
    };
    t.onData(input);
    pasteRef.current = (text, after = "") => {
      if (stopped || replaying || ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(encoder.encode((t.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text) + after));
      return true;
    };
    // xterm sends a plain Enter for Shift+Enter, so agent CLIs (Claude Code, Codex, Grok, Antigravity)
    // would submit. ESC+Enter is what Claude's /terminal-setup binds, and they all read it as a new line.
    t.attachCustomKeyEventHandler((e) => {
      if (e.key.toLowerCase() === "c" && (isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && t.hasSelection()) {
        if (e.type === "keydown") {
          void copyText(t.getSelection());
          t.clearSelection();
        }
        return false;
      }
      if (e.key !== "Enter" || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return true;
      if (e.type === "keydown") input("\x1b\r");
      return false;
    });
    t.onBinary((data) => !replaying && ws?.readyState === WebSocket.OPEN && ws.send(Uint8Array.from(data, (c) => c.charCodeAt(0))));
    t.onResize(({ cols, rows }) => send.current({ type: "resize", cols, rows }));
    inputRef.current = input;

    const wake = () => !ws && !ended && document.visibilityState === "visible" && ((retry = 0), connect());
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => el.clientWidth && el.clientHeight && fit.fit());
    });

    // Measure the cell size with the real font, or the grid comes out wrong until the next resize.
    void document.fonts.load(`13px ${FONT}`).finally(() => {
      if (stopped) return;
      t.open(el);
      // iOS zooms the page into any input under 16px when it takes focus.
      if (t.textarea) t.textarea.style.fontSize = "16px";
      fit.fit();
      observer.observe(el);
      connect();
      if (!matchMedia("(pointer: coarse)").matches) t.focus();
    });

    return () => {
      stopped = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      ws?.close();
      t.dispose();
      term.current = null;
    };
  }, [taskId, termId]);

  useEffect(() => {
    const size = Math.round(13 * textScale());
    if (term.current && term.current.options.fontSize !== size) {
      term.current.options.fontSize = size;
      fitRef.current?.fit();
    }
    if (term.current) term.current.options.theme = readTheme();
    const observer = new MutationObserver(() => term.current && (term.current.options.theme = readTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "data-palette"] });
    return () => observer.disconnect();
  }, [theme]);

  // Files pasted from the clipboard, such as a screenshot, become uploads. Capturing on the host
  // runs before xterm's own paste handler, which would paste nothing; text pastes pass through.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onPaste = (e: ClipboardEvent) => {
      if (!uploads) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      void insertFiles(files);
    };
    el.addEventListener("paste", onPaste, true);
    return () => el.removeEventListener("paste", onPaste, true);
  });

  useEffect(() => {
    if (!uploadError) return;
    const timer = setTimeout(() => setUploadError(""), 8000);
    return () => clearTimeout(timer);
  }, [uploadError]);

  async function insertFiles(files: File[]) {
    if (!files.length) return;
    setUploadError("");
    setUploading((n) => n + files.length);
    const results = await Promise.allSettled(files.map((f) => uploadFile(taskId, f)));
    setUploading((n) => n - files.length);
    const paths = results.flatMap((r) => (r.status === "fulfilled" ? [shellQuote(r.value.path)] : []));
    const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`${files[i]!.name}: ${errorMessage(r.reason)}`] : []));
    if (paths.length && !pasteRef.current(paths.join(" "), " ")) failed.unshift("The terminal isn't connected, so nothing was typed");
    if (failed.length) setUploadError(failed.join(". "));
    if (!touch) term.current?.focus();
  }

  function key(k: TerminalKey) {
    const t = term.current;
    if (!t) return;
    if (k === "ctrl") return setSticky(!ctrlRef.current);
    const app = t.modes.applicationCursorKeysMode;
    const arrow = (c: string) => (app ? `\x1bO${c}` : `\x1b[${c}`);
    const data = { esc: "\x1b", tab: "\t", up: arrow("A"), down: arrow("B"), right: arrow("C"), left: arrow("D") }[k as string] ?? k;
    inputRef.current(data);
  }

  return (
    <>
      <div
        className="relative min-h-0 flex-1 py-2 pr-1 pl-3 sm:py-3 sm:pl-5"
        onClick={() => term.current?.focus()}
        onDragEnter={(e) => uploads && hasFiles(e) && setDragging(true)}
        onDragOver={(e) => {
          if (!uploads || !hasFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)}
        onDrop={(e) => {
          if (!uploads || !hasFiles(e)) return;
          e.preventDefault();
          setDragging(false);
          void insertFiles([...e.dataTransfer.files]);
        }}
      >
        <div ref={host} className="h-full w-full" />
        <DropOverlay show={dragging}>Drop to upload and insert the path</DropOverlay>
        <div className="absolute top-2 right-3 flex max-w-[min(24rem,calc(100%-1.5rem))] flex-col items-end gap-1.5">
          {status.kind === "reconnecting" && appConnected && <Pill>Reconnecting</Pill>}
          {uploading > 0 && <Pill>{uploading === 1 ? "Uploading file" : `Uploading ${uploading} files`}</Pill>}
          {uploadError && (
            <div className="cursor-default rounded-xl bg-elevated shadow-sm" title="Dismiss" onClick={(e) => (e.stopPropagation(), setUploadError(""))}>
              <Alert>{uploadError}</Alert>
            </div>
          )}
        </div>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Attach files"
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = "";
            void insertFiles(files);
          }}
        />
        {status.kind === "closed" && (
          <div className="absolute inset-x-3 bottom-3 sm:inset-x-5">
            <Alert tone="info">This task is closed, so its terminal is gone.</Alert>
          </div>
        )}
        {status.kind === "exited" && (
          <div className="absolute inset-x-0 bottom-4 flex justify-center px-3">
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl border border-border bg-elevated py-1.5 pr-1.5 pl-4 text-sm text-muted shadow-lg">
              {status.code ? `The shell exited with code ${status.code}` : "The shell exited"}
              <div className="flex gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={X}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(termId);
                  }}
                >
                  Close tab
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={RotateCcw}
                  onClick={(e) => {
                    e.stopPropagation();
                    send.current({ type: "restart" });
                    term.current?.focus();
                  }}
                >
                  Start a new shell
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      {touch && status.kind !== "closed" && <TerminalKeys ctrl={ctrl} onKey={key} onAttach={uploads ? () => picker.current?.click() : undefined} />}
    </>
  );
}

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");

const shellQuote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

function withCtrl(data: string) {
  if (data.length !== 1) return data;
  if (data === " ") return "\0";
  if (data === "?") return "\x7f";
  const c = data.toUpperCase().charCodeAt(0);
  return c >= 64 && c <= 95 ? String.fromCharCode(c - 64) : data;
}

function readTheme(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(`--${name}`).trim();
  const dark = document.documentElement.dataset.mode === "dark";
  const [bg, fg, muted, subtle, strong] = [v("bg"), v("fg"), v("muted"), v("subtle"), v("border-strong")];
  const [red, green, yellow, blue] = [v("danger"), v("success"), v("warning"), v("info")];
  const magenta = mix(red, blue, 0.5);
  const cyan = mix(green, blue, 0.5);
  const black = dark ? strong : fg;
  const white = dark ? muted : subtle;
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: mix(bg, fg, 0.25),
    scrollbarSliderBackground: mix(bg, fg, 0.15),
    scrollbarSliderHoverBackground: mix(bg, fg, 0.25),
    scrollbarSliderActiveBackground: mix(bg, fg, 0.35),
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: subtle,
    brightRed: red,
    brightGreen: green,
    brightYellow: yellow,
    brightBlue: blue,
    brightMagenta: magenta,
    brightCyan: cyan,
    brightWhite: dark ? fg : black,
  };
}

function mix(a: string, b: string, t: number) {
  const rgb = (hex: string) => {
    const h = hex.replace("#", "");
    const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  };
  const [x, y] = [rgb(a), rgb(b)];
  if ([...x, ...y].some(Number.isNaN)) return a;
  return `#${x.map((c, i) => Math.round(c + (y[i]! - c) * t).toString(16).padStart(2, "0")).join("")}`;
}
