import assert from "node:assert/strict";
import { test } from "./test-harness";

test("nodeApi can be imported without window.require", async () => {
  const mod = await import("../src/utils/nodeApi");
  assert.equal(typeof mod.execSync, "function");
  assert.equal(typeof mod.fs, "object");
});
