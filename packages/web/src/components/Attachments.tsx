import type { PromptAttachment } from "@atac/shared";
import { FileText, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { uploadFile, uploadUrl } from "../api.ts";
import { errorMessage } from "./Alert.tsx";
import { Loader } from "./Loader.tsx";

export type PendingAttachment = {
  id: string;
  file: File;
  preview: string | null;
  progress: number | null;
  relPath: string | null;
  error: string | null;
};

const MAX_BYTES = 25 * 1024 * 1024;

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function useAttachments() {
  const [items, setItems] = useState<PendingAttachment[]>([]);
  const ref = useRef(items);
  ref.current = items;
  useEffect(() => () => ref.current.forEach((a) => a.preview && URL.revokeObjectURL(a.preview)), []);

  const update = (id: string, patch: Partial<PendingAttachment>) => setItems((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  const add = useCallback((files: File[]) => {
    const next = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      progress: null,
      relPath: null,
      error: file.size > MAX_BYTES ? "Over 25 MB" : file.size === 0 ? "Empty file" : null,
    }));
    setItems((prev) => [...prev, ...next]);
  }, []);

  const remove = useCallback((id: string) => {
    const preview = ref.current.find((a) => a.id === id)?.preview;
    if (preview) URL.revokeObjectURL(preview);
    setItems((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const clear = useCallback(() => {
    ref.current.forEach((a) => a.preview && URL.revokeObjectURL(a.preview));
    setItems([]);
  }, []);

  const upload = useCallback(async (taskId: string): Promise<string[]> => {
    const results = await Promise.allSettled(
      ref.current.map(async (a) => {
        if (a.relPath) return a.relPath;
        if (a.file.size > MAX_BYTES || a.file.size === 0) throw new Error(a.error ?? "Can't upload this file");
        update(a.id, { progress: 0, error: null });
        try {
          const { relPath } = await uploadFile(taskId, a.file, (progress) => update(a.id, { progress }));
          update(a.id, { relPath, progress: 1 });
          return relPath;
        } catch (e) {
          update(a.id, { progress: null, error: errorMessage(e) });
          throw e;
        }
      }),
    );
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length) throw new Error(failed.length === 1 ? `Could not upload a file: ${errorMessage(failed[0]!.reason)}` : `Could not upload ${failed.length} files`);
    return results.map((r) => (r as PromiseFulfilledResult<string>).value);
  }, []);

  const forget = useCallback(() => setItems((prev) => prev.map((a) => ({ ...a, relPath: null, progress: null }))), []);

  return { items, add, remove, clear, upload, forget };
}

export type Attachments = ReturnType<typeof useAttachments>;

export function PendingAttachments({ items, onRemove, disabled }: { items: PendingAttachment[]; onRemove(id: string): void; disabled?: boolean }) {
  if (!items.length) return null;
  return (
    <ul className="flex gap-2 overflow-x-auto px-1 pt-1 pb-2 [scrollbar-width:none]">
      {items.map((a) => (
        <li
          key={a.id}
          title={a.error ?? a.file.name}
          className={`relative flex h-14 max-w-56 shrink-0 items-center gap-2.5 rounded-xl border bg-surface py-1.5 pr-8 pl-1.5 ${a.error ? "border-danger/50" : "border-border"}`}
        >
          <Thumb preview={a.preview} />
          <div className="min-w-0 text-xs">
            <div className="truncate font-medium text-fg">{a.file.name}</div>
            <div className={`flex items-center gap-1 truncate ${a.error ? "text-danger" : "text-subtle"}`}>
              {a.error ? (
                <>
                  <TriangleAlert className="size-3 shrink-0" />
                  {a.error}
                </>
              ) : a.progress !== null && a.progress < 1 ? (
                <>
                  <Loader className="size-3 shrink-0" />
                  {Math.round(a.progress * 100)}%
                </>
              ) : (
                formatSize(a.file.size)
              )}
            </div>
          </div>
          {a.progress !== null && a.progress < 1 && (
            <div className="absolute inset-x-3 bottom-1 h-0.5 overflow-hidden rounded-full bg-hover">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${a.progress * 100}%` }} />
            </div>
          )}
          <button
            type="button"
            onClick={() => onRemove(a.id)}
            disabled={disabled}
            aria-label={`Remove ${a.file.name}`}
            title="Remove"
            className="absolute top-1 right-1 inline-flex size-6 items-center justify-center rounded-md text-subtle transition-colors hover:bg-hover hover:text-fg disabled:opacity-40"
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Thumb({ preview }: { preview: string | null }) {
  return preview ? (
    <img src={preview} alt="" className="size-11 shrink-0 rounded-xl object-cover" />
  ) : (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-hover text-muted">
      <FileText className="size-5" />
    </span>
  );
}

const INLINE = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export type FeedFile = { name: string; href: string; type: string; size?: number };

export const uploadedFiles = (taskId: string, attachments: PromptAttachment[]): FeedFile[] =>
  attachments.map((a) => ({ name: a.name, href: uploadUrl(taskId, a.relPath), type: a.type, size: a.size }));

export function FileGallery({ files, align = "end" }: { files: FeedFile[]; align?: "start" | "end" }) {
  const images = files.filter((f) => INLINE.includes(f.type));
  const others = files.filter((f) => !INLINE.includes(f.type));
  const side = align === "end" ? "items-end" : "items-start";
  return (
    <div className={`flex flex-col gap-1.5 ${side}`}>
      {images.length > 0 && (
        <div className={`flex flex-wrap gap-1.5 ${align === "end" ? "justify-end" : ""}`}>
          {images.map((f, i) => (
            <a
              key={`${f.href}${i}`}
              href={f.href}
              target="_blank"
              rel="noreferrer"
              title={f.size === undefined ? f.name : `${f.name} · ${formatSize(f.size)}`}
              className="block overflow-hidden rounded-xl border border-border bg-surface transition-opacity hover:opacity-90"
            >
              <img
                data-lightbox=""
                src={f.href}
                alt={f.name}
                loading="lazy"
                className={align === "end" ? "h-32 max-w-60 object-cover sm:h-36" : "max-h-64 max-w-full cursor-zoom-in object-contain sm:max-w-sm"}
              />
            </a>
          ))}
        </div>
      )}
      {others.map((f, i) => (
        <a
          key={`${f.href}${i}`}
          href={f.href}
          download={f.name}
          className="flex max-w-64 items-center gap-2.5 rounded-xl border border-border bg-surface py-1.5 pr-3 pl-1.5 transition-colors hover:bg-hover"
        >
          <Thumb preview={null} />
          <div className="min-w-0 text-xs">
            <div className="truncate font-medium text-fg">{f.name}</div>
            {f.size !== undefined && <div className="text-subtle">{formatSize(f.size)}</div>}
          </div>
        </a>
      ))}
    </div>
  );
}
