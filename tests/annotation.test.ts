import assert from "node:assert/strict";
import { Annotation } from "../src/annotation/AnnotationModel";
import { computeLineHint, fuzzyLocate } from "../src/annotation/AnnotationLocator";
import { reanchorAnnotations } from "../src/annotation/AnchorUpdater";
import { makeAnnotation, test } from "./test-harness";

test("reanchor uses occurrenceIndex and lineHint for repeated selections", () => {
  const selected = "Repeat target.";
  const oldText = "# A\nRepeat target.\n\n# B\nRepeat target.";
  const ann = makeAnnotation(oldText, selected, 1, 0);
  const newText = "# A\nRepeat target.\n\nInserted context.\n\n# B\nRepeat target.";

  const [update] = reanchorAnnotations(oldText, newText, [ann], 10);
  const expectedFrom = newText.lastIndexOf(selected);

  assert.equal(update.status, "healed");
  assert.equal(update.patch.lineHint, computeLineHint(newText, expectedFrom));
  assert.equal(update.patch.occurrenceIndex, 1);
});

test("fuzzyLocate heals a light edit near the anchor context", () => {
  const oldText = "Intro.\nThe quick brown fox jumps over the lazy dog.\nOutro.";
  const ann = makeAnnotation(oldText, "The quick brown fox jumps over the lazy dog.", 0, 8);
  const newText = "Intro.\nThe quick brown fox jumps over a lazy dog.\nOutro.";

  const result = fuzzyLocate(newText, ann);
  assert.equal(result.status, "auto-healed");
  assert.equal(newText.slice(result.from, result.to), "The quick brown fox jumps over a lazy dog.");
});

test("fuzzyLocate refuses ambiguous repeated template matches", () => {
  const ann: Annotation = {
    id: "ann-ambiguous",
    type: "note",
    filePath: "doc.md",
    createdAt: 0,
    updatedAt: 0,
    selectedText: "Alpha beta gamma delta",
    contextBefore: "",
    contextAfter: "",
    lineHint: 0,
    occurrenceIndex: 0,
    baselineHash: "test",
  };
  const doc = "Alpha beta gamma xelta\nAlpha beta gamma yelta";

  const result = fuzzyLocate(doc, ann);
  assert.equal(result.status, "drifted");
});

test("fuzzyLocate can recover long selections from stable prefix and suffix", () => {
  const selected = `START ${"a".repeat(300)} MID ${"b".repeat(300)} END`;
  const oldText = `Before\n${selected}\nAfter`;
  const ann = makeAnnotation(oldText, selected, 0, 10);
  const changed = `START ${"a".repeat(300)} CHANGED ${"b".repeat(300)} END`;
  const newText = `Before\n${changed}\nAfter`;

  const result = fuzzyLocate(newText, ann);
  assert.equal(result.status, "auto-healed");
  assert.equal(newText.slice(result.from, result.to), changed);
});
