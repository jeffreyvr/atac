import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { useEffect, useRef } from "react";

const tokenColors: Record<string, { color?: string; fontStyle?: string }> = {
  meta: { color: "var(--muted)" },
  keyword: { color: "var(--info)" },
  "atom,bool,url,contentSeparator,labelName": { color: "var(--warning)" },
  "literal,inserted": { color: "var(--warning)" },
  "string,deleted": { color: "var(--success)" },
  "regexp,escape,special(string)": { color: "color-mix(in oklab, var(--success) 50%, var(--warning))" },
  "definition(variableName)": { color: "var(--fg)" },
  "local(variableName)": { color: "var(--fg)" },
  "typeName,namespace": { color: "color-mix(in oklab, var(--info) 55%, var(--success))" },
  className: { color: "color-mix(in oklab, var(--info) 55%, var(--success))" },
  "special(variableName),macroName": { color: "color-mix(in oklab, var(--info) 50%, var(--danger))" },
  "definition(propertyName)": { color: "var(--fg)" },
  comment: { color: "var(--subtle)", fontStyle: "italic" },
  invalid: { color: "var(--danger)" },
};

const highlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) => {
    const { color: _color, ...rest } = spec;
    return { ...rest, ...tokenColors[String(spec.tag)] };
  }),
);

const sans = '"Geist Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

// The font size comes from the host element, so phones get 16px and iOS does not zoom into the editor.
const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: '"JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, monospace', lineHeight: "1.6", fontVariantLigatures: "none", overscrollBehavior: "contain" },
  ".cm-content": { padding: "12px 0", caretColor: "var(--fg)" },
  ".cm-line": { padding: "0 16px 0 12px" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--subtle)", border: "none", borderRight: "1px solid var(--border)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "3ch" },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--hover) 45%, transparent)" },
  ".cm-referenced": { backgroundColor: "color-mix(in oklab, var(--accent) 14%, transparent)", boxShadow: "inset 2px 0 0 var(--accent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--muted)" },
  ".cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in oklab, var(--accent) 30%, transparent)" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in oklab, var(--accent) 15%, transparent)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in oklab, var(--accent) 25%, transparent)", outline: "none" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "color-mix(in oklab, var(--danger) 25%, transparent)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in oklab, var(--warning) 22%, transparent)", outline: "none" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in oklab, var(--warning) 45%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--surface)", color: "var(--fg)", fontFamily: sans },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "8px 40px 8px 12px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" },
  ".cm-panel.cm-search br": { display: "none" },
  ".cm-panel.cm-search label": { fontSize: "0.85em", color: "var(--muted)", display: "inline-flex", alignItems: "center", gap: "4px" },
  ".cm-panel.cm-search input[type=checkbox]": { accentColor: "var(--accent)", margin: "0" },
  ".cm-panel.cm-search [name=close]": { top: "50%", right: "12px", transform: "translateY(-50%)", color: "var(--muted)", fontSize: "18px", cursor: "pointer" },
  ".cm-textfield": {
    fontSize: "inherit",
    color: "var(--fg)",
    backgroundColor: "var(--elevated)",
    border: "1px solid var(--border)",
    borderRadius: "10px",
    padding: "3px 10px",
    margin: "0",
    outline: "none",
  },
  ".cm-textfield:focus": { borderColor: "var(--border-strong)" },
  ".cm-button": {
    fontSize: "0.85em",
    color: "var(--fg)",
    backgroundImage: "none",
    backgroundColor: "var(--hover)",
    border: "none",
    borderRadius: "9999px",
    padding: "4px 10px",
    margin: "0",
    cursor: "pointer",
  },
  ".cm-button:active": { backgroundImage: "none", backgroundColor: "var(--border-strong)" },
});

const markLines = StateEffect.define<{ line: number; end: number } | null>();
const referencedLine = Decoration.line({ class: "cm-referenced" });

const referenced = StateField.define({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const e of tr.effects) {
      if (!e.is(markLines)) continue;
      if (!e.value) return Decoration.none;
      const ranges: Range<Decoration>[] = [];
      for (let n = e.value.line; n <= e.value.end; n++) ranges.push(referencedLine.range(tr.state.doc.line(n).from));
      return Decoration.set(ranges);
    }
    return marks.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

function reveal(v: EditorView, line?: number, end?: number) {
  const lines = v.state.doc.lines;
  if (!line || line > lines) return void v.dispatch({ effects: markLines.of(null) });
  const last = Math.min(end ?? line, lines);
  const from = v.state.doc.line(line).from;
  v.dispatch({
    selection: { anchor: from },
    effects: [markLines.of({ line, end: last }), EditorView.scrollIntoView(from, { y: last > line + 3 ? "start" : "center", yMargin: 48 })],
  });
}

const lineSeparatorOf = (content: string) => (content.includes("\r\n") ? "\r\n" : content.includes("\r") ? "\r" : undefined);

export function CodeEditor(props: { path: string; content: string; line?: number; end?: number; onChange(value: string): void; onSave(): void }) {
  const { path, content, line, end, onChange, onSave } = props;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const callbacks = useRef({ onChange, onSave });
  callbacks.current = { onChange, onSave };
  const target = useRef({ line, end });
  target.current = { line, end };

  useEffect(() => {
    view.current = new EditorView({ parent: host.current! });
    return () => view.current?.destroy();
  }, []);

  useEffect(() => {
    const v = view.current!;
    const language = new Compartment();
    const separator = lineSeparatorOf(content);
    v.setState(
      EditorState.create({
        doc: content,
        extensions: [
          separator ? EditorState.lineSeparator.of(separator) : [],
          lineNumbers(),
          referenced,
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: false }),
          syntaxHighlighting(highlightStyle),
          keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => (callbacks.current.onSave(), true) },
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callbacks.current.onChange(u.state.doc.toString());
          }),
          EditorView.contentAttributes.of({ "aria-label": `Edit ${path}`, autocapitalize: "off", autocorrect: "off", spellcheck: "false" }),
          theme,
          language.of([]),
        ],
      }),
    );
    v.scrollDOM.scrollTo(0, 0);
    reveal(v, target.current.line, target.current.end);
    let cancelled = false;
    const desc = LanguageDescription.matchFilename(languages, path.split("/").pop() ?? path);
    desc?.load().then((support) => {
      if (!cancelled) v.dispatch({ effects: language.reconfigure(support) });
    });
    return () => {
      cancelled = true;
    };
  }, [path, content]);

  const shown = useRef(target.current);
  useEffect(() => {
    if (shown.current.line === line && shown.current.end === end) return;
    shown.current = { line, end };
    reveal(view.current!, line, end);
  }, [line, end]);

  return <div ref={host} className="h-full min-h-0 text-base md:text-[13px]" />;
}
