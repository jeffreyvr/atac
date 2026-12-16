import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { IconButton } from "./Button.tsx";

export type LightboxImage = { src: string; alt: string };

export const LIGHTBOX_ATTR = "data-lightbox";
export const TURN_ATTR = "data-turn";

function groupOf(root: HTMLElement, img: HTMLImageElement): HTMLImageElement[] {
  const own = img.closest<HTMLElement>(`[${TURN_ATTR}]`);
  if (own) return [...own.querySelectorAll<HTMLImageElement>(`img[${LIGHTBOX_ATTR}]`)];
  const nodes = [...root.querySelectorAll<HTMLElement>(`[${TURN_ATTR}], img[${LIGHTBOX_ATTR}]`)];
  const isTurn = (n: HTMLElement) => n.hasAttribute(TURN_ATTR);
  const at = nodes.indexOf(img);
  let start = at;
  while (start > 0 && !isTurn(nodes[start - 1]!)) start--;
  let end = at;
  while (end < nodes.length - 1 && !isTurn(nodes[end + 1]!)) end++;
  return nodes.slice(start, end + 1).filter((n): n is HTMLImageElement => n instanceof HTMLImageElement && !n.closest(`[${TURN_ATTR}]`));
}

export function useLightbox() {
  const [state, setState] = useState<{ images: LightboxImage[]; index: number } | null>(null);
  const onClick = useCallback((e: MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const img = (e.target as HTMLElement).closest?.(`img[${LIGHTBOX_ATTR}]`);
    if (!(img instanceof HTMLImageElement)) return;
    e.preventDefault();
    const group = groupOf(e.currentTarget, img);
    setState({ images: group.map((g) => ({ src: g.currentSrc || g.src, alt: g.alt })), index: Math.max(0, group.indexOf(img)) });
  }, []);
  const lightbox = state && (
    <Lightbox images={state.images} index={state.index} onIndex={(index) => setState({ ...state, index })} onClose={() => setState(null)} />
  );
  return { onClick, lightbox };
}

export function Lightbox({ images, index, onIndex, onClose }: { images: LightboxImage[]; index: number; onIndex(i: number): void; onClose(): void }) {
  const image = images[index]!;
  const many = images.length > 1;
  const step = useCallback((d: number) => onIndex((index + d + images.length) % images.length), [index, images.length, onIndex]);
  const touch = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" && many) step(1);
      else if (e.key === "ArrowLeft" && many) step(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many, onClose, step]);

  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => previous?.focus?.(), [previous]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.alt || "Image"}
      className="fixed inset-0 z-50 flex flex-col bg-bg/95 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const start = touch.current;
        const endX = e.changedTouches[0]?.clientX;
        touch.current = null;
        if (many && start !== null && endX !== undefined && Math.abs(endX - start) > 50) step(endX < start ? 1 : -1);
      }}
    >
      <div className="flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-4">
        <span className="min-w-0 flex-1 truncate text-sm text-muted">
          {many && (
            <span className="text-fg tabular-nums">
              {index + 1} / {images.length}
            </span>
          )}
          {many && image.alt && " · "}
          {image.alt}
        </span>
        <a
          href={image.src}
          target="_blank"
          rel="noreferrer noopener"
          aria-label="Open original"
          title="Open original"
          className="inline-flex size-9 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          <ExternalLink className="size-[18px]" />
        </a>
        <IconButton autoFocus icon={X} label="Close" onClick={onClose} />
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-3 sm:p-6" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <img key={image.src} src={image.src} alt={image.alt} className="max-h-full max-w-full rounded-xl border border-border object-contain shadow-2xl" />
        {many && (
          <>
            <IconButton icon={ChevronLeft} label="Previous image" variant="secondary" onClick={() => step(-1)} className="absolute top-1/2 left-3 -translate-y-1/2 sm:left-5" />
            <IconButton icon={ChevronRight} label="Next image" variant="secondary" onClick={() => step(1)} className="absolute top-1/2 right-3 -translate-y-1/2 sm:right-5" />
          </>
        )}
      </div>
    </div>
  );
}
