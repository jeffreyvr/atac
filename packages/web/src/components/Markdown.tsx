import type { Task } from "@atac/shared";
import { memo, useCallback, useMemo, type MouseEvent } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { rawFileUrl } from "../api.ts";
import { filesHref, LOCATION_SUFFIX, splitLocation } from "../fileRef.ts";
import { navigate } from "../router.ts";

const linkClass = "text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent";
const codeClass = "rounded-md bg-hover px-1.5 py-0.5 font-mono text-[0.85em]";

const components: Components = {
  p: (props) => <p className="my-3 first:mt-0 last:mb-0" {...props} />,
  h1: (props) => <h1 className="mt-6 mb-3 text-[1.15em] font-semibold first:mt-0" {...props} />,
  h2: (props) => <h2 className="mt-5 mb-2.5 text-[1em] font-semibold first:mt-0" {...props} />,
  h3: (props) => <h3 className="mt-4 mb-2 font-semibold first:mt-0" {...props} />,
  ul: (props) => <ul className="my-3 list-disc space-y-1 pl-5 marker:text-subtle" {...props} />,
  ol: (props) => <ol className="my-3 list-decimal space-y-1 pl-5 marker:text-subtle" {...props} />,
  li: (props) => <li className="pl-1" {...props} />,
  strong: (props) => <strong className="font-semibold" {...props} />,
  a: (props) => <a className={linkClass} target="_blank" rel="noreferrer noopener" {...props} />,
  blockquote: (props) => <blockquote className="my-3 border-l-2 border-border-strong pl-3 text-muted" {...props} />,
  hr: () => <hr className="my-5 border-border" />,
  pre: (props) => <pre className="my-3 overflow-x-auto rounded-xl border border-border bg-surface px-3.5 py-3 font-mono text-[13px] leading-5 [&>code]:bg-transparent [&>code]:p-0" {...props} />,
  table: (props) => (
    <div className="my-3 overflow-x-auto rounded-xl border border-border">
      <table className="w-full text-left text-[0.95em]" {...props} />
    </div>
  ),
  th: (props) => <th className="border-b border-border bg-surface px-3 py-2 font-medium" {...props} />,
  img: ({ src, alt }) =>
    src ? (
      <a href={String(src)} target="_blank" rel="noreferrer noopener" className="my-3 block w-fit overflow-hidden rounded-xl border border-border bg-surface transition-opacity hover:opacity-90">
        <img data-lightbox="" src={String(src)} alt={alt ?? ""} loading="lazy" className="max-h-64 max-w-full cursor-zoom-in object-contain sm:max-w-sm" />
      </a>
    ) : null,
  td: (props) => <td className="border-b border-border px-3 py-2 align-top [tr:last-child>&]:border-b-0" {...props} />,
};

const URL_SCHEME_NOT_LINE_NUMBER = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
const isFilePath = (url: string) => url.startsWith("file://") || (!URL_SCHEME_NOT_LINE_NUMBER.test(url) && !url.startsWith("#") && !url.startsWith("//"));

const CODE_EXT =
  "ts|tsx|js|jsx|mjs|cjs|json|md|mdx|css|scss|html|vue|svelte|astro|php|blade|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|cs|sh|bash|zsh|yml|yaml|toml|ini|env|sql|prisma|graphql|xml|txt|lock|dockerfile";
const FILE_REF = new RegExp(String.raw`^(?:\.{0,2}/)?[\w@~.\-/]*?[\w\-]+\.(?:${CODE_EXT})${LOCATION_SUFFIX}$`, "i");

type TaskRef = Pick<Task, "id" | "worktree">;

function fileTabUrl(task: TaskRef, raw: string): string | null {
  let target = raw.replace(/^file:\/\//, "");
  try {
    target = decodeURIComponent(target);
  } catch {}
  const ref = splitLocation(target);
  let path = ref.path.replace(/[?#].*$/, "");
  if (path.startsWith(task.worktree + "/")) path = path.slice(task.worktree.length + 1);
  path = path.replace(/^\.\//, "");
  if (!path || path.startsWith("/") || path.split("/").includes("..")) return null;
  return filesHref(task.id, { ...ref, path });
}

function openInApp(e: MouseEvent<HTMLElement>, href: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(href);
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)$/i;

export const Markdown = memo(function Markdown({ children, task, className = "text-sm" }: { children: string; task?: TaskRef; className?: string }) {
  const urlTransform = useCallback(
    (url: string, key: string) => {
      if (!task || !isFilePath(url)) return defaultUrlTransform(url);
      if (key === "href" && !IMAGE.test(url.replace(/[?#:].*$/, ""))) return fileTabUrl(task, url) ?? "";
      let path = url.replace(/^file:\/\//, "").replace(/[?#].*$/, "");
      try {
        path = decodeURIComponent(path);
      } catch {}
      if (path.startsWith(task.worktree + "/")) path = path.slice(task.worktree.length + 1);
      try {
        return path ? rawFileUrl(task.id, path) : "";
      } catch {
        return "";
      }
    },
    [task],
  );
  const parts = useMemo<Components>(
    () => ({
      ...components,
      a: ({ href, ...props }) =>
        href?.startsWith("/t/") ? <a className={linkClass} href={href} onClick={(e) => openInApp(e, href)} {...props} /> : <a className={linkClass} href={href} target="_blank" rel="noreferrer noopener" {...props} />,
      code: ({ children: text, className, ...props }) => {
        const ref = task && !className && typeof text === "string" && FILE_REF.test(text.trim()) ? fileTabUrl(task, text.trim()) : null;
        if (!ref) return <code className={`${codeClass} ${className ?? ""}`} {...props}>{text}</code>;
        return (
          <a href={ref} onClick={(e) => openInApp(e, ref)} title="Open in Files" className={`${codeClass} cursor-pointer underline decoration-border-strong underline-offset-2 hover:decoration-fg`}>
            {text}
          </a>
        );
      },
    }),
    [task],
  );
  return (
    <div className={`leading-relaxed break-words ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={parts} urlTransform={urlTransform}>
        {children}
      </ReactMarkdown>
    </div>
  );
});
