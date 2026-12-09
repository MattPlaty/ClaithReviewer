import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  frameworkSourceHashes,
  readFramework,
} from "../src/server/framework-source.ts";

test("the copied framework preserves its original hashes and full records", async () => {
  const frameworkDirectory = fileURLToPath(new URL("../framework/", import.meta.url));
  const framework = await readFramework(frameworkDirectory);

  assert.equal(framework.requirements.length, 36);
  assert.equal(framework.conditions.length, 82);

  for (const [relativePath, expectedHash] of Object.entries(frameworkSourceHashes)) {
    const fileBytes = await readFile(new URL(`../framework/${relativePath}`, import.meta.url));
    const actualHash = createHash("sha256").update(fileBytes).digest("hex");

    assert.equal(actualHash, expectedHash, relativePath);
  }

  const originalRequirements = JSON.parse(
    await readFile(new URL("../framework/registers/requirements.json", import.meta.url), "utf8"),
  );

  assert.deepEqual(framework.requirements, originalRequirements);
});
