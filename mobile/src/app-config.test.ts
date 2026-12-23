import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";

test("excludes on-device finance data from Android Auto Backup", () => {
  const config = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
  assert.equal(config.expo.android.allowBackup, false);
});
