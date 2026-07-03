import { Annotation, LocateResult } from "./AnnotationModel";

interface RawMatch {
  from: number;
  to: number;
  line: number;
}

interface SearchRange {
  start: number;
  end: number;
}

interface RoughCandidate {
  from: number;
  to: number;
  trigram: number;
}

interface ScoredCandidate extends RoughCandidate {
  edit: number;
  context: number;
  line: number;
  score: number;
}

function findAll(doc: string, needle: string): RawMatch[] {
  if (!needle) return [];
  const out: RawMatch[] = [];
  let i = 0;
  while (i <= doc.length - needle.length) {
    const idx = doc.indexOf(needle, i);
    if (idx < 0) break;
    out.push({ from: idx, to: idx + needle.length, line: lineOf(doc, idx) });
    i = idx + Math.max(1, needle.length);
  }
  return out;
}

function lineOf(doc: string, offset: number): number {
  // 1-based line number, matching Obsidian's lineHint
  let line = 1;
  for (let i = 0; i < offset && i < doc.length; i++) {
    if (doc.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Locate an annotation in `doc` using the layered strategy from
 * docs/technical-design.md §4.3.
 */
export function locate(doc: string, ann: Annotation): LocateResult {
  if (!ann.selectedText) return { status: "drifted" };

  // Step 1: full anchor (contextBefore + selectedText + contextAfter)
  const full = ann.contextBefore + ann.selectedText + ann.contextAfter;
  let matches = findAll(doc, full);
  if (matches.length === 1) {
    const m = matches[0];
    const from = m.from + ann.contextBefore.length;
    const to = from + ann.selectedText.length;
    return { status: "strict", from, to };
  }

  if (matches.length > 1) {
    const sorted = [...matches].sort(
      (a, b) => Math.abs(a.line - ann.lineHint) - Math.abs(b.line - ann.lineHint),
    );
    const best = sorted[0];
    const from = best.from + ann.contextBefore.length;
    const to = from + ann.selectedText.length;
    return { status: "strict", from, to };
  }

  // Step 2: contextBefore + selectedText (right context dropped)
  matches = findAll(doc, ann.contextBefore + ann.selectedText);
  if (matches.length === 1) {
    const m = matches[0];
    const from = m.from + ann.contextBefore.length;
    const to = from + ann.selectedText.length;
    return { status: "strict", from, to };
  }

  // Step 3: selectedText + contextAfter (left context dropped)
  matches = findAll(doc, ann.selectedText + ann.contextAfter);
  if (matches.length === 1) {
    const m = matches[0];
    const from = m.from;
    const to = from + ann.selectedText.length;
    return { status: "strict", from, to };
  }

  // Step 4: bare selectedText, disambiguated by occurrenceIndex / lineHint
  const occ = findAll(doc, ann.selectedText);
  if (occ.length === 0) return { status: "drifted" };
  if (occ.length === 1) {
    return { status: "fuzzy", from: occ[0].from, to: occ[0].to };
  }
  // Prefer occurrenceIndex if in range, otherwise nearest lineHint.
  let pick: RawMatch | undefined;
  if (ann.occurrenceIndex >= 0 && ann.occurrenceIndex < occ.length) {
    pick = occ[ann.occurrenceIndex];
  } else {
    pick = [...occ].sort(
      (a, b) => Math.abs(a.line - ann.lineHint) - Math.abs(b.line - ann.lineHint),
    )[0];
  }
  return {
    status: "fuzzy",
    from: pick.from,
    to: pick.to,
    candidates: occ.filter((m) => m !== pick).map((m) => ({ from: m.from, to: m.to })),
  };
}

// ---------------------------------------------------------------------------
// fuzzyLocate — edit-distance based approximate matching (方案 A)
// ---------------------------------------------------------------------------

/** Minimum confidence threshold for auto-healed matches */
const AUTO_HEAL_THRESHOLD = 0.62;
/** Distinct candidates closer than this are treated as ambiguous */
const MIN_SCORE_MARGIN = 0.04;
/** Maximum selectedText length for fuzzy search (performance guard) */
const MAX_FUZZY_LENGTH = 500;
/** Edge size used to locate long selections without an O(n*m) edit distance pass */
const LONG_EDGE_LENGTH = 160;
/** Number of rough trigram candidates to re-score with edit distance */
const MAX_EDIT_CANDIDATES = 12;
/** Sliding window step size (trade-off: smaller = more precise, larger = faster) */
const WINDOW_STEP = 8;

/**
 * Attempt to locate a drifted annotation using edit-distance fuzzy matching.
 *
 * When `locate()` returns `drifted` (exact text not found), this function
 * slides a window of the expected size across the document and computes
 * a similarity score for each position. The best match above the threshold
 * is returned as an `auto-healed` result.
 *
 * Performance: O(doc.length / step * needle.length) — fast enough for
 * typical Obsidian documents (< 100KB) with step=8.
 */
export function fuzzyLocate(doc: string, ann: Annotation): LocateResult {
  if (!ann.selectedText) return { status: "drifted" };
  if (doc.length === 0) return { status: "drifted" };

  const needle = ann.selectedText;
  const needleLen = needle.length;
  if (needleLen > MAX_FUZZY_LENGTH) return locateLongSelectionByEdges(doc, ann);

  // Step 1: Narrow search region around lineHint for performance.
  // If lineHint is available, search ±50 lines around it.
  const range = searchRangeAroundLine(doc, ann.lineHint);
  const windowLengths = candidateWindowLengths(needleLen, doc.length);

  // Step 2: Sliding window trigram search. Keep several candidates because
  // repeated templates often produce near-identical rough scores.
  let rough: RoughCandidate[] = [];

  for (const windowLen of windowLengths) {
    if (windowLen <= 0 || range.end - range.start < windowLen) continue;
    const lastPos = range.end - windowLen;
    for (let pos = range.start; pos <= lastPos; pos += WINDOW_STEP) {
      rough = pushRoughCandidate(rough, {
        from: pos,
        to: pos + windowLen,
        trigram: trigramSimilarity(needle, doc.slice(pos, pos + windowLen)),
      });
    }
    if ((lastPos - range.start) % WINDOW_STEP !== 0) {
      rough = pushRoughCandidate(rough, {
        from: lastPos,
        to: lastPos + windowLen,
        trigram: trigramSimilarity(needle, doc.slice(lastPos, lastPos + windowLen)),
      });
    }
  }

  if (rough.length === 0) return { status: "drifted" };

  // Step 3: Refine top trigram candidates with exact edit-distance and
  // anchor metadata scoring.
  const refined = refineCandidates(doc, ann, rough, windowLengths, range);
  if (refined.length === 0) return { status: "drifted" };

  const best = refined[0];
  if (best.score < AUTO_HEAL_THRESHOLD) {
    return { status: "drifted" };
  }

  const ambiguous = refined.find((candidate) =>
    candidate !== best
    && !regionsOverlap(best, candidate)
    && best.score - candidate.score < MIN_SCORE_MARGIN
  );
  if (ambiguous) {
    return { status: "drifted" };
  }

  return {
    status: "auto-healed",
    from: best.from,
    to: best.to,
    confidence: best.score,
  };
}

function searchRangeAroundLine(doc: string, lineHint: number): SearchRange {
  if (lineHint <= 0) return { start: 0, end: doc.length };

  return {
    start: Math.max(0, offsetForLine(doc, Math.max(1, lineHint - 50)) - 200),
    end: Math.min(doc.length, offsetForLine(doc, lineHint + 50) + 200),
  };
}

function offsetForLine(doc: string, line: number): number {
  if (line <= 1) return 0;
  let current = 1;
  for (let i = 0; i < doc.length; i++) {
    if (doc.charCodeAt(i) === 10) {
      current++;
      if (current >= line) return i + 1;
    }
  }
  return doc.length;
}

function candidateWindowLengths(needleLen: number, docLen: number): number[] {
  const spread = Math.max(2, Math.min(40, Math.floor(needleLen * 0.12)));
  const min = Math.max(1, needleLen - spread);
  const max = Math.min(docLen, needleLen + spread);
  const step = spread <= 10 ? 1 : Math.ceil(spread / 6);
  const lengths = new Set<number>([needleLen, min, max]);
  for (let len = min; len <= max; len += step) {
    lengths.add(len);
  }
  return [...lengths].sort((a, b) => a - b);
}

function pushRoughCandidate(candidates: RoughCandidate[], next: RoughCandidate): RoughCandidate[] {
  const overlapIdx = candidates.findIndex((candidate) => regionsOverlap(candidate, next));
  if (overlapIdx >= 0) {
    if (candidates[overlapIdx].trigram >= next.trigram) return candidates;
    const replaced = [...candidates];
    replaced[overlapIdx] = next;
    replaced.sort((a, b) => b.trigram - a.trigram);
    return replaced.slice(0, MAX_EDIT_CANDIDATES);
  }

  const out = [...candidates, next];
  out.sort((a, b) => b.trigram - a.trigram);
  return out.slice(0, MAX_EDIT_CANDIDATES);
}

function refineCandidates(
  doc: string,
  ann: Annotation,
  rough: RoughCandidate[],
  windowLengths: number[],
  range: SearchRange,
): ScoredCandidate[] {
  const seen = new Set<string>();
  const out: ScoredCandidate[] = [];

  for (const candidate of rough) {
    const refineStart = Math.max(range.start, candidate.from - WINDOW_STEP * 2);
    const refineEnd = Math.min(range.end, candidate.from + WINDOW_STEP * 2);
    for (let pos = refineStart; pos <= refineEnd; pos++) {
      for (const len of windowLengths) {
        const to = pos + len;
        if (to > range.end || to > doc.length) continue;
        const key = `${pos}:${to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(scoreCandidate(doc, ann, pos, to));
      }
    }
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, MAX_EDIT_CANDIDATES);
}

function scoreCandidate(doc: string, ann: Annotation, from: number, to: number): ScoredCandidate {
  const candidate = doc.slice(from, to);
  const edit = normalizedEditSimilarity(ann.selectedText, candidate);
  const trigram = trigramSimilarity(ann.selectedText, candidate);
  const context = contextSimilarity(doc, ann, from, to);
  const line = lineHintScore(doc, ann.lineHint, from);
  return {
    from,
    to,
    trigram,
    edit,
    context,
    line,
    score: edit * 0.65 + trigram * 0.15 + context * 0.15 + line * 0.05,
  };
}

function contextSimilarity(doc: string, ann: Annotation, from: number, to: number): number {
  let score = 0;
  let parts = 0;

  if (ann.contextBefore) {
    const expected = ann.contextBefore.slice(-80);
    const actual = doc.slice(Math.max(0, from - expected.length), from);
    score += normalizedEditSimilarity(expected, actual);
    parts++;
  }

  if (ann.contextAfter) {
    const expected = ann.contextAfter.slice(0, 80);
    const actual = doc.slice(to, Math.min(doc.length, to + expected.length));
    score += normalizedEditSimilarity(expected, actual);
    parts++;
  }

  return parts > 0 ? score / parts : 0.5;
}

function lineHintScore(doc: string, lineHint: number, from: number): number {
  if (lineHint <= 0) return 0.5;
  const delta = Math.abs(lineOf(doc, from) - lineHint);
  return Math.max(0, 1 - delta / 50);
}

function regionsOverlap(a: RoughCandidate, b: RoughCandidate): boolean {
  const overlap = Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
  const shorter = Math.min(a.to - a.from, b.to - b.from);
  return shorter > 0 && overlap / shorter >= 0.5;
}

function locateLongSelectionByEdges(doc: string, ann: Annotation): LocateResult {
  const needle = ann.selectedText;
  const edgeLen = Math.min(LONG_EDGE_LENGTH, Math.max(20, Math.floor(needle.length / 4)));
  const prefix = needle.slice(0, edgeLen);
  const suffix = needle.slice(-edgeLen);
  const minLen = Math.max(edgeLen * 2, Math.floor(needle.length * 0.7));
  const maxLen = Math.ceil(needle.length * 1.3);
  const candidates: ScoredCandidate[] = [];

  for (const prefixMatch of findAll(doc, prefix)) {
    let searchFrom = Math.max(prefixMatch.from + edgeLen, prefixMatch.from + minLen - edgeLen);
    const searchTo = Math.min(doc.length, prefixMatch.from + maxLen);
    while (searchFrom <= searchTo) {
      const suffixIdx = doc.indexOf(suffix, searchFrom);
      if (suffixIdx < 0 || suffixIdx > searchTo) break;
      const from = prefixMatch.from;
      const to = suffixIdx + suffix.length;
      const lengthScore = Math.max(0, 1 - Math.abs((to - from) - needle.length) / needle.length);
      const context = contextSimilarity(doc, ann, from, to);
      const line = lineHintScore(doc, ann.lineHint, from);
      const score = lengthScore * 0.55 + context * 0.3 + line * 0.15;
      candidates.push({
        from,
        to,
        trigram: 1,
        edit: lengthScore,
        context,
        line,
        score,
      });
      searchFrom = suffixIdx + 1;
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best || best.score < 0.72) return { status: "drifted" };
  const secondDistinct = candidates.find((candidate) => candidate !== best && !regionsOverlap(best, candidate));
  if (secondDistinct && best.score - secondDistinct.score < MIN_SCORE_MARGIN) {
    return { status: "drifted" };
  }

  return {
    status: "auto-healed",
    from: best.from,
    to: best.to,
    confidence: best.score,
  };
}

/**
 * Trigram similarity — a fast approximation of edit distance similarity.
 * Computes the Jaccard coefficient of the sets of character trigrams.
 * Returns 0..1 where 1 = identical.
 *
 * Faster than Levenshtein for medium-length strings and sufficient for
 * our "find the closest match" use case.
 */
function trigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 3 || b.length < 3) {
    // For very short strings, fall back to character overlap
    if (a.length === 0 && b.length === 0) return 1;
    if (a.length === 0 || b.length === 0) return 0;
    const setA = new Set(a);
    const setB = new Set(b);
    let inter = 0;
    for (const ch of setA) { if (setB.has(ch)) inter++; }
    return inter / (setA.size + setB.size - inter);
  }

  const triA = trigramSet(a);
  const triB = trigramSet(b);

  let intersection = 0;
  for (const tg of triA.keys()) {
    if (triB.has(tg)) intersection++;
  }

  const union = triA.size + triB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function trigramSet(s: string): Set<number> {
  // Use numeric hash of trigrams for speed
  const set = new Set<number>();
  for (let i = 0; i <= s.length - 3; i++) {
    // Simple rolling hash for 3-char trigrams
    const h = (s.charCodeAt(i) << 16) | (s.charCodeAt(i + 1) << 8) | s.charCodeAt(i + 2);
    set.add(h);
  }
  return set;
}

function normalizedEditSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const distance = levenshteinDistance(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Uint16Array(b.length + 1);
  let curr = new Uint16Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost,
      );
    }
    [prev, curr] = [curr, prev];
  }

  return prev[b.length];
}

/**
 * Compute the occurrenceIndex of `selectedText` whose match starts at
 * exactly `at` (used at creation time).
 */
export function computeOccurrenceIndex(doc: string, selectedText: string, at: number): number {
  if (!selectedText) return 0;
  let count = 0;
  let i = 0;
  while (i <= at) {
    const idx = doc.indexOf(selectedText, i);
    if (idx < 0 || idx > at) break;
    if (idx === at) return count;
    count++;
    i = idx + Math.max(1, selectedText.length);
  }
  return count;
}

export function computeLineHint(doc: string, at: number): number {
  return lineOf(doc, at);
}

export function extractContext(doc: string, from: number, to: number, span = 50): {
  contextBefore: string;
  contextAfter: string;
} {
  const start = Math.max(0, from - span);
  const end = Math.min(doc.length, to + span);
  return {
    contextBefore: doc.slice(start, from),
    contextAfter: doc.slice(to, end),
  };
}
