import { TextOffsetEdit, whitespaceEdits } from './edits';
import { formatText } from './format';
import { JsonFormatter } from './json/formatter';
import { MarkupScanner, MarkupTokenKind } from './markup/scanner';
import { Output } from './output';
import { FormatLanguage, FormatRefusal, LayoutOptions, isWhitespace } from './types';

export interface TextRange {
    readonly start: number;
    readonly end: number;
}

export type EditOutcome =
    | { readonly ok: true; readonly edits: TextOffsetEdit[]; readonly itemCount: number }
    | { readonly ok: false; readonly reason: string; readonly offset: number };

/** Formats a whole document, or one complete value or element within it. */
export function formatToEdits(
    language: FormatLanguage,
    text: string,
    options: LayoutOptions,
    range?: TextRange,
): EditOutcome {
    if (range !== undefined) {
        return formatRange(language, text, options, range);
    }
    const outcome = formatText(language, text, options);
    return outcome.ok
        ? {
              ok: true,
              edits: whitespaceEdits(text, outcome.text),
              itemCount: outcome.itemCount,
          }
        : outcome;
}

function formatRange(
    language: FormatLanguage,
    text: string,
    options: LayoutOptions,
    range: TextRange,
): EditOutcome {
    let { start, end } = range;
    while (start < end && isWhitespace(text.charCodeAt(start))) {
        start += 1;
    }
    while (end > start && isWhitespace(text.charCodeAt(end - 1))) {
        end -= 1;
    }
    if (start === end) {
        return { ok: true, edits: [], itemCount: 0 };
    }
    const problem = rangeProblem(language, text, start, end);
    if (problem !== null) {
        return { ok: false, ...problem };
    }
    const selected = text.slice(start, end);
    const outcome = formatText(language, selected, {
        ...options,
        insertFinalNewline: false,
        linePrefix: indentationAt(text, start),
    });
    if (!outcome.ok) {
        return { ...outcome, offset: outcome.offset + start };
    }
    const edits = whitespaceEdits(selected, outcome.text).map((edit) => ({
        start: edit.start + start,
        end: edit.end + start,
        newText: edit.newText,
    }));
    return { ok: true, edits, itemCount: outcome.itemCount };
}

/** A selection is only safe when it does not start inside a string, comment or preserved area. */
function rangeProblem(
    language: FormatLanguage,
    text: string,
    start: number,
    end: number,
): { reason: string; offset: number } | null {
    const before = text.slice(0, start);
    try {
        if (language === 'json' || language === 'jsonc') {
            const scanner = new JsonFormatter(new Output(NO_LAYOUT), NO_LAYOUT);
            scanner.write(before);
            return scanner.unfinished === ''
                ? null
                : { reason: 'Select one complete value', offset: start };
        }
        const scanner = new MarkupScanner(language, { token: () => {}, end: () => {} });
        scanner.write(before);
        // Refuses when the selection starts inside a tag, comment or CDATA section.
        scanner.end();
        if (!isSingleElement(language, text, start, end)) {
            return { reason: 'Select one complete element', offset: start };
        }
        return before.includes('xml:space')
            ? {
                  reason: 'This part may be covered by xml:space; format the document',
                  offset: start,
              }
            : null;
    } catch (error: unknown) {
        if (error instanceof FormatRefusal) {
            return { reason: error.message, offset: error.offset };
        }
        throw error;
    }
}

const NO_LAYOUT: LayoutOptions = {
    indentUnit: '',
    eol: '\n',
    linePrefix: '',
    insertFinalNewline: false,
    minify: true,
};

function isSingleElement(
    language: 'xml' | 'html',
    text: string,
    start: number,
    end: number,
): boolean {
    let depth = 0;
    let topLevel = 0;
    let onlyElements = true;
    const scanner = new MarkupScanner(language, {
        token: (kind: MarkupTokenKind) => {
            if (kind === 'close') {
                depth -= 1;
                return;
            }
            if (depth === 0) {
                topLevel += 1;
                onlyElements &&= kind === 'open' || kind === 'empty';
            }
            if (kind === 'open') {
                depth += 1;
            }
        },
        end: () => {},
    });
    scanner.write(text.slice(start, end));
    scanner.end();
    return topLevel === 1 && onlyElements;
}

function indentationAt(text: string, offset: number): string {
    const lineStart = Math.max(
        text.lastIndexOf('\n', offset - 1),
        text.lastIndexOf('\r', offset - 1),
    );
    let end = lineStart + 1;
    while (end < offset && (text[end] === ' ' || text[end] === '\t')) {
        end += 1;
    }
    return text.slice(lineStart + 1, end);
}
