import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "../src/secrets.ts";
import { openState } from "../src/server.ts";

test("a project's previews get the user's GitHub token as GH_TOKEN only after the user turns it on", async () => {
  const db = openState(mkdtempSync(join(tmpdir(), "atac-preview-github-")));
  db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'p', '/tmp/p', 0)");
  const store = new SecretStore(db);
  store.set("p1", { LICENSE_KEY: "lic" });
  let asked = 0;
  const token = async () => (asked++, "gho_user");

  expect(await store.previewValues("p1", token)).toEqual({ LICENSE_KEY: "lic" });
  expect(asked).toBe(0);

  store.setSharesGitHub("p1", true);
  expect(await store.previewValues("p1", token)).toEqual({ LICENSE_KEY: "lic", GH_TOKEN: "gho_user" });
  expect(await store.previewValues("p1", async () => null)).toEqual({ LICENSE_KEY: "lic" });

  store.set("p1", { GH_TOKEN: "ghp_project" });
  expect((await store.previewValues("p1", token)).GH_TOKEN).toBe("ghp_project");

  store.setSharesGitHub("p1", false);
  store.remove("p1", "GH_TOKEN");
  expect(await store.previewValues("p1", token)).toEqual({ LICENSE_KEY: "lic" });
});
