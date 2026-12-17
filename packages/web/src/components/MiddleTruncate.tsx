export function MiddleTruncate({ text, tail = 12 }: { text: string; tail?: number }) {
  const cut = Math.max(0, text.length - tail);
  return (
    <span className="flex min-w-0" title={text}>
      <span className="truncate">{text.slice(0, cut)}</span>
      <span className="shrink-0 whitespace-pre">{text.slice(cut)}</span>
    </span>
  );
}
