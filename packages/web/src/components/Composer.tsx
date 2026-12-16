import { ArrowUp, LoaderCircle, Mic, Plus, Square, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode, type RefObject } from "react";
import { PendingAttachments, type Attachments } from "./Attachments.tsx";
import { IconButton } from "./Button.tsx";
import { Textarea } from "./Field.tsx";
import { useDictation } from "./useDictation.ts";

const coarsePointer = matchMedia("(pointer: coarse)");

export function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  placeholder,
  disabled,
  working,
  toolbar,
  minRows = 1,
  autoFocus,
  attachments,
}: {
  value: string;
  onChange(value: string): void;
  onSubmit(): void;
  onStop?: () => void;
  placeholder: string;
  disabled?: boolean;
  working?: boolean;
  toolbar?: ReactNode;
  minRows?: number;
  autoFocus?: boolean;
  attachments?: Attachments;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const files = attachments?.items ?? [];
  const canAttach = !!attachments && !disabled;
  const hasContent = value.trim().length > 0 || files.length > 0;
  const canSend = !disabled && hasContent;
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  const valueRef = useRef(value);
  valueRef.current = value;
  const dictation = useDictation((text) => {
    const v = valueRef.current;
    onChange(v && !/\s$/.test(v) ? `${v} ${text}` : v + text);
    ref.current?.focus();
  });
  const recording = dictation.status === "recording";
  const pressedAt = useRef(0);

  // Short messages get one row, with the buttons beside the text; longer ones move the buttons below. The textarea
  // is the same element in both, so switching never drops focus or the caret.
  const [overflows, setOverflows] = useState(false);
  const compactWidth = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const [fitsOneRow, setFitsOneRow] = useState(true);
  useMeasureOnRenderAndResize(form, () => {
    if (!form.current || !tools.current) return;
    const next = form.current.clientWidth - naturalWidth(tools.current.children) - BUTTONS_WIDTH >= MIN_TEXT_WIDTH;
    if (next !== fitsOneRow) setFitsOneRow(next);
  });
  const expanded = minRows > 1 || !fitsOneRow || overflows || value.includes("\n") || files.length > 0 || dictation.status !== "idle" || !!dictation.error;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    if (minRows === 1 && !value) setOverflows(false);
    else if (minRows === 1 && !expanded) {
      const line = parseFloat(getComputedStyle(el).lineHeight) || 24;
      if (el.scrollHeight > line * 1.5 + 8) {
        compactWidth.current = el.clientWidth;
        setOverflows(true);
      }
    } else if (overflows && !value.includes("\n") && textWidth(el, value) < compactWidth.current - 24) setOverflows(false);
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [value, expanded, overflows, minRows]);

  return (
    <form
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSend) onSubmit();
      }}
      onDragOver={(e) => {
        if (!canAttach || !hasFiles(e)) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (!canAttach || !hasFiles(e)) return;
        e.preventDefault();
        attachments.add([...e.dataTransfer.files]);
      }}
      className={`rounded-3xl border bg-elevated shadow-sm transition-colors focus-within:border-border-strong ${expanded ? "p-2" : "p-1.5"} ${dragging ? "border-accent ring-4 ring-accent/10" : "border-border"}`}
    >
      {attachments && <PendingAttachments items={files} onRemove={attachments.remove} disabled={disabled} />}
      <div className="flex flex-wrap items-center gap-1">
      <Textarea
        bare
        ref={ref}
        value={value}
        rows={minRows}
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files];
          if (!canAttach || !pasted.length) return;
          e.preventDefault();
          attachments.add(pasted);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && recording) {
            e.preventDefault();
            return dictation.cancel();
          }
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          if (coarsePointer.matches && !(e.metaKey || e.ctrlKey)) return;
          e.preventDefault();
          if (canSend) onSubmit();
        }}
        className={`block leading-6 ${expanded ? "order-first basis-full px-2.5 pt-1.5 pb-1" : "order-2 min-w-0 flex-1 px-1.5 py-1"}`}
      />
      {dictation.error && (
        <div className="order-first flex basis-full items-center gap-1.5 px-2.5 pb-1 text-xs text-danger">
          <span className="min-w-0 flex-1">{dictation.error}</span>
          <button type="button" onClick={dictation.clearError} aria-label="Dismiss" className="rounded-sm p-0.5 text-subtle hover:text-fg">
            <X className="size-3.5" />
          </button>
        </div>
      )}
        {attachments && (
          <>
            {/* No `accept` or `capture`, so phones offer the camera, photos, and files together. */}
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attachments.add([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <IconButton
              type="button"
              icon={Plus}
              label="Attach files"
              size="sm"
              variant="secondary"
              className="order-1 rounded-full!"
              disabled={!canAttach}
              onClick={() => picker.current?.click()}
            />
          </>
        )}
        <div ref={tools} className={`order-3 flex min-w-0 items-center justify-end gap-0.5 ${expanded ? "flex-1" : "shrink"}`}>
          {recording ? (
            <span className="flex items-center gap-2 px-2 text-[13px] text-muted">
              <span className="size-2 rounded-full bg-danger" style={{ transform: `scale(${1 + dictation.level * 0.8})` }} />
              Listening… release or tap to stop, Esc to cancel
            </span>
          ) : dictation.status === "transcribing" ? (
            <span className="flex items-center gap-2 px-2 text-[13px] text-muted">
              <LoaderCircle className="size-3.5 animate-spin" />
              Transcribing…
            </span>
          ) : (
            toolbar
          )}
        </div>
        {recording && <IconButton type="button" icon={X} label="Cancel dictation" size="sm" className="order-4 rounded-full!" onClick={dictation.cancel} />}
        <IconButton
          type="button"
          icon={dictation.status === "transcribing" ? LoaderCircle : Mic}
          label={recording ? "Stop dictation" : "Dictate"}
          size="sm"
          variant={recording ? "primary" : "secondary"}
          disabled={disabled || dictation.status === "transcribing"}
          className={`order-4 touch-none select-none rounded-full! ${dictation.status === "transcribing" ? "[&>svg]:animate-spin" : ""}`}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            if (recording) return dictation.stop();
            pressedAt.current = Date.now();
            void dictation.start();
          }}
          onPointerUp={() => {
            if (pressedAt.current && Date.now() - pressedAt.current > 400) dictation.stop();
            pressedAt.current = 0;
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            if (recording) dictation.stop();
            else void dictation.start();
          }}
        />
        {working && onStop && (
          <IconButton type="button" icon={Square} label="Stop the agent" variant="secondary" size="sm" onClick={onStop} className="order-4 rounded-full! [&>svg]:fill-current" />
        )}
        {(!working || !onStop || hasContent) && (
          <IconButton type="submit" icon={ArrowUp} label={working ? "Queue message" : "Send"} variant="primary" size="sm" className="order-4 rounded-full!" disabled={!canSend} />
        )}
      </div>
    </form>
  );
}

const BUTTON_SIZE = 32;
const BUTTON_GAP = 4;
const COMPOSER_PADDING = 14;
const BUTTONS_WIDTH = 3 * BUTTON_SIZE + 4 * BUTTON_GAP + COMPOSER_PADDING;
const OPTION_GAP = 2;
const MIN_TEXT_WIDTH = 200;

let measurer: CanvasRenderingContext2D | null = null;

function naturalWidth(children: HTMLCollection): number {
  return [...children].reduce((w, c) => w + (c as HTMLElement).offsetWidth + OPTION_GAP, 0);
}

function useMeasureOnRenderAndResize(target: RefObject<HTMLElement | null>, measure: () => void) {
  useLayoutEffect(measure);
  const latest = useRef(measure);
  latest.current = measure;
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => latest.current());
    if (target.current) observer.observe(target.current);
    return () => observer.disconnect();
  }, [target]);
}

function textWidth(el: HTMLTextAreaElement, value: string): number {
  measurer ??= document.createElement("canvas").getContext("2d");
  if (!measurer) return Infinity;
  const style = getComputedStyle(el);
  measurer.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return measurer.measureText(value).width;
}
