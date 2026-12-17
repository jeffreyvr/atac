import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const src = join(import.meta.dir, "../../web/src");

test("the web app shows loading with Loader, not a spinning icon", () => {
  const offenders = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) =>
      readFileSync(join(src, f), "utf8")
        .split("\n")
        .flatMap((line, i) => (/animate-spin|LoaderCircle|Loader2/.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
    );
  expect(offenders, "Use <Loader /> from components/index.ts (or icon={Loader} on a button) instead").toEqual([]);
});
