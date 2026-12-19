import { File, Search as SearchIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { listAllFiles } from "./api.ts";
import { Alert, Dialog, errorMessage, Loader } from "./components/index.ts";
import { filesHref, splitLocation } from "./fileRef.ts";
import { navigate } from "./router.ts";

const LIMIT = 50;

type Match = { path: string; score: number; hits: Set<number> };

const isBoundary = (c: string | undefined) => c === undefined || c === "/" || c === "." || c === "-" || c === "_" || c === " ";

const SCORE = {
  nameContainsQuery: 1000,
  nameStartsWithQuery: 200,
  perLetter: 1,
  letterFollowsLetter: 5,
  letterStartsWord: 3,
  letterInName: 2,
  scatteredWeight: 4,
  scatteredPathLength: 1 / 8,
};

function matchInFileName(path: string, query: string, nameStart: number): Match | null {
  const at = path.toLowerCase().indexOf(query, nameStart);
  if (at < 0) return null;
  const hits = new Set(Array.from(query, (_, i) => at + i));
  return { path, score: SCORE.nameContainsQuery + (at === nameStart ? SCORE.nameStartsWithQuery : 0) - path.length, hits };
}

function matchScattered(path: string, query: string, nameStart: number): Match | null {
  const lower = path.toLowerCase();
  const hits = new Set<number>();
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const c of query) {
    const at = lower.indexOf(c, from);
    if (at < 0) return null;
    hits.add(at);
    score +=
      SCORE.perLetter +
      (at === previous + 1 ? SCORE.letterFollowsLetter : 0) +
      (isBoundary(path[at - 1]) ? SCORE.letterStartsWord : 0) +
      (at >= nameStart ? SCORE.letterInName : 0);
    previous = at;
    from = at + 1;
  }
  return { path, score: score * SCORE.scatteredWeight - path.length * SCORE.scatteredPathLength, hits };
}

function match(path: string, query: string): Match | null {
  const nameStart = path.lastIndexOf("/") + 1;
  const queryIsFileName = !query.includes("/");
  return (queryIsFileName && matchInFileName(path, query, nameStart)) || matchScattered(path, query, nameStart);
}

export function FileFinder({ taskId, onClose }: { taskId: string; onClose(): void }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    listAllFiles(taskId).then(
      (r) => setFiles(r.files),
      (e) => setError(errorMessage(e)),
    );
  }, [taskId]);

  const { path: wanted, lines } = splitLocation(query.trim());
  const needle = wanted.toLowerCase().replace(/\s+/g, "").replace(/^\.\//, "");
  const results = useMemo(() => {
    if (!files || !needle) return [];
    const found: Match[] = [];
    for (const f of files) {
      const m = match(f, needle);
      if (m) found.push(m);
    }
    return found.sort((a, b) => b.score - a.score).slice(0, LIMIT);
  }, [files, needle]);
  const selected = Math.min(index, results.length - 1);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  function open(path: string) {
    onClose();
    navigate(filesHref(taskId, { path, lines }));
  }

  return (
    <Dialog label="Find a file" onClose={onClose} className="sm:h-auto sm:max-h-[60vh] sm:max-w-xl sm:self-start sm:mt-[12vh]">
      <label className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4 sm:h-12">
        <SearchIcon className="size-4 shrink-0 text-subtle" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setIndex(Math.max(0, Math.min(results.length - 1, selected + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter" && results[selected]) open(results[selected].path);
          }}
          placeholder="Find a file, such as routes/web.php:34"
          aria-label="Find a file"
          enterKeyHint="go"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-base outline-none [&::-webkit-search-cancel-button]:hidden placeholder:text-subtle sm:text-sm"
          type="search"
        />
        <button type="button" onClick={onClose} className="-mr-1 shrink-0 rounded-md px-1.5 py-1 text-sm text-muted active:text-fg sm:hidden">
          Cancel
        </button>
      </label>
      <ul ref={list} role="listbox" aria-label="Files" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {error ? (
          <li className="p-1.5">
            <Alert>{error}</Alert>
          </li>
        ) : !files ? (
          <li className="flex items-center justify-center gap-2 px-3 py-6 text-sm text-subtle">
            <Loader className="size-4" /> Loading files
          </li>
        ) : !needle ? (
          <li className="px-3 py-6 text-center text-sm text-subtle">Type part of a file's name or path. Add :34 to jump to a line.</li>
        ) : results.length === 0 ? (
          <li className="px-3 py-6 text-center text-sm text-subtle">No files match.</li>
        ) : (
          results.map((m, i) => (
            <li key={m.path} role="option" aria-selected={i === selected} data-index={i}>
              <button
                onClick={() => open(m.path)}
                onMouseMove={() => setIndex(i)}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2.5 text-left text-sm active:bg-hover sm:h-9 sm:py-0 ${i === selected ? "sm:bg-hover" : ""}`}
              >
                <File className="size-4 shrink-0 text-subtle" />
                <MatchedPath match={m} />
              </button>
            </li>
          ))
        )}
      </ul>
    </Dialog>
  );
}

function MatchedPath({ match: { path, hits } }: { match: Match }) {
  const nameStart = path.lastIndexOf("/") + 1;
  const piece = (from: number, to: number, className: string) => (
    <span className={`min-w-0 truncate ${className}`}>
      {[...path.slice(from, to)].map((c, i) => (hits.has(from + i) ? <b key={i} className="font-semibold text-fg">{c}</b> : c))}
    </span>
  );
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-2" title={path}>
      {piece(nameStart, path.length, "max-w-[75%] shrink-0 text-fg")}
      {nameStart > 0 && piece(0, nameStart - 1, "flex-1 text-xs text-subtle")}
    </span>
  );
}
