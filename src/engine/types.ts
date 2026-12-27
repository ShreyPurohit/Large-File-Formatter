export type FormatLanguage = 'json' | 'jsonc' | 'xml' | 'html';

/** How whitespace is laid out. Everything else in the document is copied unchanged. */
export interface LayoutOptions {
    readonly indentUnit: string;
    readonly eol: '\n' | '\r\n';
    /** Added after every line break. Used to align a formatted selection with its surroundings. */
    readonly linePrefix: string;
    readonly insertFinalNewline: boolean;
    readonly minify: boolean;
}

/**
 * Thrown when a document cannot be formatted without risking its content.
 * Callers must leave the original untouched.
 */
export class FormatRefusal extends Error {
    public constructor(
        message: string,
        /** Offset of the problem from the start of the input. */
        public readonly offset: number,
    ) {
        super(message);
        this.name = 'FormatRefusal';
    }
}

/** The only characters the formatter may add or remove. Deliberately narrower than `\s`. */
export function isWhitespace(code: number): boolean {
    return code === 32 || code === 10 || code === 13 || code === 9;
}

export function isBlank(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (!isWhitespace(text.charCodeAt(i))) {
            return false;
        }
    }
    return true;
}
