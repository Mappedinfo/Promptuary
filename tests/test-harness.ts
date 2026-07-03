import { Annotation } from "../src/annotation/AnnotationModel";
import { computeLineHint, computeOccurrenceIndex, extractContext } from "../src/annotation/AnnotationLocator";

export type TestFn = () => void | Promise<void>;

const tests: Array<{ name: string; fn: TestFn }> = [];

export function test(name: string, fn: TestFn): void {
  tests.push({ name, fn });
}

export async function runTests(): Promise<void> {
  for (const { name, fn } of tests) {
    await fn();
    console.log(`ok - ${name}`);
  }
  console.log(`${tests.length} tests passed`);
}

export function nthIndexOf(text: string, needle: string, occurrence: number): number {
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) throw new Error(`Could not find occurrence ${occurrence} of ${needle}`);
    if (i === occurrence) return idx;
    from = idx + needle.length;
  }
  throw new Error("unreachable");
}

export function makeAnnotation(
  doc: string,
  selectedText: string,
  occurrence: number,
  contextSpan = 20,
): Annotation {
  const from = nthIndexOf(doc, selectedText, occurrence);
  const to = from + selectedText.length;
  const { contextBefore, contextAfter } = extractContext(doc, from, to, contextSpan);
  return {
    id: `ann-${occurrence}`,
    type: "note",
    filePath: "doc.md",
    createdAt: 0,
    updatedAt: 0,
    selectedText,
    contextBefore,
    contextAfter,
    lineHint: computeLineHint(doc, from),
    occurrenceIndex: computeOccurrenceIndex(doc, selectedText, from),
    baselineHash: "test",
  };
}
