import * as Diff from "diff";

export interface DiffBlock {
	index: number;
	type: "added" | "removed" | "unchanged";
	content: string;
	lineEnding: "" | "\n" | "\r\n" | "\r";
	oldLineNumber?: number; // for removed/unchanged lines
	newLineNumber?: number; // for added/unchanged lines
}

interface LineToken {
	content: string;
	lineEnding: "" | "\n" | "\r\n" | "\r";
}

/**
 * Compute a line-level diff between original and modified text.
 * Returns structured blocks suitable for rendering in DiffModal.
 */
export function computeDiff(original: string, modified: string): DiffBlock[] {
	const changes = Diff.diffLines(original, modified);
	const blocks: DiffBlock[] = [];
	let oldLine = 1;
	let newLine = 1;
	let index = 0;

	for (const change of changes) {
		const lines = splitLinesPreservingEndings(change.value || "");

		if (change.added) {
			for (const line of lines) {
				blocks.push({
					index,
					type: "added",
					content: line.content,
					lineEnding: line.lineEnding,
					newLineNumber: newLine++,
				});
				index++;
			}
		} else if (change.removed) {
			for (const line of lines) {
				blocks.push({
					index,
					type: "removed",
					content: line.content,
					lineEnding: line.lineEnding,
					oldLineNumber: oldLine++,
				});
				index++;
			}
		} else {
			for (const line of lines) {
				blocks.push({
					index,
					type: "unchanged",
					content: line.content,
					lineEnding: line.lineEnding,
					oldLineNumber: oldLine++,
					newLineNumber: newLine++,
				});
				index++;
			}
		}
	}

	return blocks;
}

function splitLinesPreservingEndings(value: string): LineToken[] {
	const lines: LineToken[] = [];
	let start = 0;

	while (start < value.length) {
		let i = start;
		while (i < value.length && value[i] !== "\n" && value[i] !== "\r") i++;

		let lineEnding: LineToken["lineEnding"] = "";
		if (i < value.length) {
			if (value[i] === "\r" && value[i + 1] === "\n") {
				lineEnding = "\r\n";
				i += 2;
			} else {
				lineEnding = value[i] as "\n" | "\r";
				i++;
			}
		}

		lines.push({
			content: value.slice(start, lineEnding ? i - lineEnding.length : i),
			lineEnding,
		});
		start = i;
	}

	return lines;
}

/**
 * Count how many changed lines are in the diff.
 */
export function countChangedLines(blocks: DiffBlock[]): {
	added: number;
	removed: number;
} {
	let added = 0;
	let removed = 0;
	for (const b of blocks) {
		if (b.type === "added") added++;
		if (b.type === "removed") removed++;
	}
	return { added, removed };
}

/**
 * Merge the diff back into the final text by applying accepted changes.
 * `acceptMap` maps change index → boolean (true = accept, false = reject).
 * For removed lines, accept = remove them. For added lines, accept = keep them.
 */
export function applyPartialDiff(
	original: string,
	blocks: DiffBlock[],
	acceptMap: Map<number, boolean>,
): string {
	let result = "";
	for (const block of blocks) {
		const accepted = acceptMap.get(block.index);
		switch (block.type) {
			case "unchanged":
				result += block.content + block.lineEnding;
				break;
			case "removed":
				// If accepted → remove (skip). If rejected → keep.
				if (accepted === true) {
					// Remove: don't push
				} else {
					result += block.content + block.lineEnding;
				}
				break;
			case "added":
				// If accepted → keep. If rejected → skip.
				if (accepted !== false) {
					result += block.content + block.lineEnding;
				}
				break;
		}
	}
	return result;
}

/**
 * Full acceptance: return the modified text directly.
 */
export function acceptAll(original: string, modified: string): string {
	return modified;
}

/**
 * Full rejection: return the original text.
 */
export function rejectAll(original: string): string {
	return original;
}
