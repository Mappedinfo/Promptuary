import assert from "node:assert/strict";
import { applyPartialDiff, computeDiff } from "../src/diff/DiffCalculator";
import { test } from "./test-harness";

function changedAcceptMap(
  blocks: ReturnType<typeof computeDiff>,
  predicate: (content: string) => boolean,
): Map<number, boolean> {
  const map = new Map<number, boolean>();
  for (const block of blocks) {
    if (block.type === "unchanged") continue;
    map.set(block.index, predicate(block.content));
  }
  return map;
}

test("applyPartialDiff preserves missing EOF newline", () => {
  const blocks = computeDiff("a\nb", "a\nB");
  const merged = applyPartialDiff("a\nb", blocks, changedAcceptMap(blocks, () => true));
  assert.equal(merged, "a\nB");
});

test("applyPartialDiff preserves EOF newline", () => {
  const blocks = computeDiff("a\nb\n", "a\nB\n");
  const merged = applyPartialDiff("a\nb\n", blocks, changedAcceptMap(blocks, () => true));
  assert.equal(merged, "a\nB\n");
});

test("applyPartialDiff preserves CRLF endings", () => {
  const blocks = computeDiff("a\r\nb\r\n", "a\r\nB\r\n");
  const accepted = applyPartialDiff("a\r\nb\r\n", blocks, changedAcceptMap(blocks, () => true));
  const rejected = applyPartialDiff("a\r\nb\r\n", blocks, changedAcceptMap(blocks, () => false));
  assert.equal(accepted, "a\r\nB\r\n");
  assert.equal(rejected, "a\r\nb\r\n");
});

test("applyPartialDiff can accept one change without changing unrelated EOF state", () => {
  const blocks = computeDiff("a\nb\nc", "A\nb\nC");
  const merged = applyPartialDiff("a\nb\nc", blocks, changedAcceptMap(blocks, (content) =>
    content.toLowerCase() === "a"
  ));
  assert.equal(merged, "A\nb\nc");
});
