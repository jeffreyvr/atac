import { expect, test } from "bun:test";
import { vapidSubject } from "../src/push.ts";

test("the VAPID subject is a public https origin, since Apple rejects localhost and mailto:…@localhost", () => {
  expect(vapidSubject(["http://atac.lan:3000", "https://atac.example.ts.net"])).toBe("https://atac.example.ts.net");
  expect(vapidSubject(["https://localhost:3443"])).toBe("https://github.com/jeffreyvr/atac");
  expect(vapidSubject([])).toBe("https://github.com/jeffreyvr/atac");
});
