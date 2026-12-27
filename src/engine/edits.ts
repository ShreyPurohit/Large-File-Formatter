import { isWhitespace } from './types';

export interface TextOffsetEdit {
    readonly start: number;
    readonly end: number;
    readonly newText: string;
}

/**
 * VS Code merges larger sets of edits into one, which loses the cursor. Sending one edit
 * ourselves lets the command put the cursor back.
 */
export const MAX_SEPARATE_EDITS = 1000;

/**
 * Describes the difference between a document and its formatted version. Only whitespace
 * differs, so small changes become one edit per gap, which keeps cursors and folds in place.
 */
export function whitespaceEdits(original: string, formatted: string): TextOffsetEdit[] {
    const edits: TextOffsetEdit[] = [];
    let i = 0;
    let j = 0;
    while (i < original.length || j < formatted.length) {
        const start = i;
        const formattedStart = j;
        while (i < original.length && isWhitespace(original.charCodeAt(i))) {
            i += 1;
        }
        while (j < formatted.length && isWhitespace(formatted.charCodeAt(j))) {
            j += 1;
        }
        const newText = formatted.slice(formattedStart, j);
        if (original.slice(start, i) !== newText) {
            if (edits.length === MAX_SEPARATE_EDITS) {
                return [singleEdit(original, formatted, edits[0].start)];
            }
            edits.push({ start, end: i, newText });
        }
        while (
            i < original.length &&
            j < formatted.length &&
            original.charCodeAt(i) === formatted.charCodeAt(j) &&
            !isWhitespace(original.charCodeAt(i))
        ) {
            i += 1;
            j += 1;
        }
    }
    return edits;
}

/** Finds the same character in the formatted text by counting the characters that never change. */
export function mapOffset(original: string, formatted: string, offset: number): number {
    let remaining = 0;
    for (let i = 0; i < offset; i++) {
        if (!isWhitespace(original.charCodeAt(i))) {
            remaining += 1;
        }
    }
    let j = 0;
    while (j < formatted.length) {
        if (!isWhitespace(formatted.charCodeAt(j))) {
            if (remaining === 0) {
                break;
            }
            remaining -= 1;
        }
        j += 1;
    }
    return j;
}

function singleEdit(original: string, formatted: string, start: number): TextOffsetEdit {
    const longest = Math.min(original.length, formatted.length) - start;
    let suffix = 0;
    while (
        suffix < longest &&
        original.charCodeAt(original.length - 1 - suffix) ===
            formatted.charCodeAt(formatted.length - 1 - suffix)
    ) {
        suffix += 1;
    }
    return {
        start,
        end: original.length - suffix,
        newText: formatted.slice(start, formatted.length - suffix),
    };
}
