import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { IconButton } from "./Button.tsx";

const supported = typeof CSS !== "undefined" && "highlights" in CSS;

function findRanges(root: HTMLElement, query: string): Range[] {
  const pieces: { node: Text; start: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    pieces.push({ node: n, start: text.length });
    text += n.data;
  }
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase();
  const ranges: Range[] = [];
  let at = 0;
  const locate = (offset: number): [Text, number] => {
    while (at < pieces.length - 1 && pieces[at + 1]!.start <= offset) at++;
    const piece = pieces[at]!;
    return [piece.node, offset - piece.start];
  };
  for (let i = haystack.indexOf(needle); i >= 0; i = haystack.indexOf(needle, i + needle.length)) {
    const range = document.createRange();
    range.setStart(...locate(i));
    range.setEnd(...locate(i + needle.length));
    ranges.push(range);
  }
  return ranges;
}

function firstMatchInView(ranges: Range[], scroller: HTMLElement): number {
  const top = scroller.getBoundingClientRect().top;
  const below = ranges.findIndex((r) => r.getBoundingClientRect().top >= top);
  return below >= 0 ? below : ranges.length - 1;
}

function scrollToMatch(scroller: HTMLElement, range: Range | undefined) {
  if (!range) return;
  const box = scroller.getBoundingClientRect();
  const r = range.getBoundingClientRect();
  if (r.top < box.top + 24 || r.bottom > box.bottom - 24) scroller.scrollTop += r.top - box.top - box.height / 2;
}

export function FindBar({ root, requestCount, onClose }: { root: RefObject<HTMLElement | null>; requestCount: number; onClose(): void }) {
  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState<Range[]>([]);
  const [current, setCurrent] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.select(), [requestCount]);

  useEffect(() => {
    const el = root.current;
    if (!el || !query) return setRanges([]);
    const found = findRanges(el, query);
    const start = firstMatchInView(found, el);
    setRanges(found);
    setCurrent(start);
    scrollToMatch(el, found[start]);
    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setRanges(findRanges(el, query)));
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [root, query]);

  const index = Math.min(Math.max(current, 0), ranges.length - 1);
  const active = ranges[index];

  useEffect(() => {
    if (!supported) return;
    CSS.highlights.set("find", new Highlight(...ranges.filter((r) => r !== active)));
    if (active) CSS.highlights.set("find-current", new Highlight(active));
    else CSS.highlights.delete("find-current");
    return () => {
      CSS.highlights.delete("find");
      CSS.highlights.delete("find-current");
    };
  }, [ranges, active]);

  const step = (by: number) => {
    if (!ranges.length || !root.current) return;
    const next = (index + by + ranges.length) % ranges.length;
    setCurrent(next);
    scrollToMatch(root.current, ranges[next]);
  };

  return (
    <div role="search" className="flex h-11 shrink-0 items-center gap-1 border-b border-border pr-2 pl-4">
      <Search className="size-4 shrink-0 text-subtle" />
      <input
        ref={input}
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="Find in thread…"
        aria-label="Find in thread"
        enterKeyHint="search"
        className="min-w-0 flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-subtle sm:text-sm"
      />
      {query && (
        <span aria-live="polite" className="shrink-0 px-1 text-xs text-subtle tabular-nums">
          {ranges.length ? `${index + 1} of ${ranges.length}` : "No matches"}
        </span>
      )}
      <IconButton icon={ChevronUp} label="Previous match" size="sm" disabled={!ranges.length} onClick={() => step(-1)} />
      <IconButton icon={ChevronDown} label="Next match" size="sm" disabled={!ranges.length} onClick={() => step(1)} />
      <IconButton icon={X} label="Close find" size="sm" onClick={onClose} />
    </div>
  );
}
