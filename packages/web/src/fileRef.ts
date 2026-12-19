export type Lines = { line: number; end?: number };
export type FileRef = { path: string; lines?: Lines };

const COLON_LINES = String.raw`:(\d+)(?:[-–](\d+))?(?::\d+)?`;
const GITHUB_LINES = String.raw`#L(\d+)(?:-L?(\d+))?`;
const LOCATION = new RegExp(`(?:${COLON_LINES}|${GITHUB_LINES})$`);
const uncaptured = (pattern: string) => pattern.replaceAll("(\\d+)", "\\d+");
export const LOCATION_SUFFIX = `(?:${uncaptured(COLON_LINES)}|${uncaptured(GITHUB_LINES)})?`;

export function splitLocation(raw: string): FileRef {
  const m = raw.match(LOCATION);
  if (!m) return { path: raw };
  return { path: raw.slice(0, m.index), lines: toLines(Number(m[1] ?? m[3]), Number(m[2] ?? m[4])) };
}

function toLines(line: number, end: number): Lines | undefined {
  if (!line) return undefined;
  return end > line ? { line, end } : { line };
}

export function filesHref(taskId: string, { path, lines }: FileRef): string {
  const where = lines ? `&line=${lines.line}${lines.end ? `-${lines.end}` : ""}` : "";
  return `/t/${taskId}/files?path=${encodeURIComponent(path)}${where}`;
}

export function readLineParam(param: string | null): Lines | undefined {
  const m = param?.match(/^(\d+)(?:-(\d+))?$/);
  return m ? toLines(Number(m[1]), Number(m[2])) : undefined;
}
