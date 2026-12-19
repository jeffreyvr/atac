import { expect, test } from "bun:test";
import { filesHref, LOCATION_SUFFIX, readLineParam, splitLocation } from "../src/fileRef.ts";

test("splits the lines off a file reference", () => {
  expect(splitLocation("routes/web.php")).toEqual({ path: "routes/web.php" });
  expect(splitLocation("routes/web.php:34")).toEqual({ path: "routes/web.php", lines: { line: 34 } });
  expect(splitLocation("routes/web.php:34-36")).toEqual({ path: "routes/web.php", lines: { line: 34, end: 36 } });
  expect(splitLocation("routes/web.php:34–36")).toEqual({ path: "routes/web.php", lines: { line: 34, end: 36 } });
  expect(splitLocation("a.ts:34:5")).toEqual({ path: "a.ts", lines: { line: 34 } });
  expect(splitLocation("src/a.tsx#L10-L20")).toEqual({ path: "src/a.tsx", lines: { line: 10, end: 20 } });
  expect(splitLocation("src/a.tsx#L10")).toEqual({ path: "src/a.tsx", lines: { line: 10 } });
});

test("a range that ends before it starts is one line", () => {
  expect(splitLocation("a.ts:40-30")).toEqual({ path: "a.ts", lines: { line: 40 } });
  expect(readLineParam("40-30")).toEqual({ line: 40 });
});

test("the suffix pattern accepts what splitLocation reads", () => {
  const ref = new RegExp(`^a\\.ts${LOCATION_SUFFIX}$`);
  for (const ok of ["a.ts", "a.ts:34", "a.ts:34-36", "a.ts:34:5", "a.ts#L34", "a.ts#L34-L36", "a.ts#L34-36"]) expect(ref.test(ok)).toBe(true);
  for (const bad of ["a.ts:", "a.ts:x", "a.ts#34"]) expect(ref.test(bad)).toBe(false);
});

test("lines go to the Files tab and come back from its URL", () => {
  const href = filesHref("T", { path: "routes/web.php", lines: { line: 34, end: 36 } });
  expect(href).toBe("/t/T/files?path=routes%2Fweb.php&line=34-36");
  expect(readLineParam(new URL(href, "http://x").searchParams.get("line"))).toEqual({ line: 34, end: 36 });
  expect(filesHref("T", { path: "a.ts" })).toBe("/t/T/files?path=a.ts");
  expect(readLineParam(null)).toBeUndefined();
  expect(readLineParam("abc")).toBeUndefined();
});
