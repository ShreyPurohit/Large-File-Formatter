import { createFingerprint } from './fingerprint';
import { JsonFormatter } from './json/formatter';
import { LayoutAnalyzer, MarkupFormatter } from './markup/formatter';
import { MarkupDialect, MarkupScanner } from './markup/scanner';
import { Output } from './output';
import { FormatLanguage, FormatRefusal, LayoutOptions, isBlank } from './types';

export type FormatOutcome =
    | { readonly ok: true; readonly text: string; readonly itemCount: number }
    | { readonly ok: false; readonly reason: string; readonly offset: number };

export interface Formatting {
    write(chunk: string): void;
    end(): void;
    readonly itemCount: number;
}

/** Runs `feed` for each pass that needs to see the whole input, then returns the writing pass. */
export function prepareFormatting(
    language: FormatLanguage,
    options: LayoutOptions,
    out: Output,
    feed: (receiver: { write(chunk: string): void; end(): void }) => void,
): Formatting {
    if (language === 'json' || language === 'jsonc') {
        return new JsonFormatter(out, options);
    }
    const dialect: MarkupDialect = language;
    const analyzer = new LayoutAnalyzer(dialect);
    feed(new MarkupScanner(dialect, analyzer));
    const formatter = new MarkupFormatter(dialect, analyzer.plan, out, options);
    const scanner = new MarkupScanner(dialect, formatter);
    return {
        write: (chunk) => scanner.write(chunk),
        end: () => scanner.end(),
        get itemCount() {
            return formatter.itemCount;
        },
    };
}

/** Formats a document held in memory. Returns a refusal rather than a result it cannot vouch for. */
export function formatText(
    language: FormatLanguage,
    text: string,
    options: LayoutOptions,
): FormatOutcome {
    if (isBlank(text)) {
        return { ok: true, text, itemCount: 0 };
    }
    try {
        const out = new Output(options);
        const formatting = prepareFormatting(language, options, out, (receiver) => {
            receiver.write(text);
            receiver.end();
        });
        formatting.write(text);
        formatting.end();
        const formatted = out.take();
        if (summarize(language, text) !== summarize(language, formatted)) {
            return {
                ok: false,
                reason: 'The result did not match the original content (please report this)',
                offset: 0,
            };
        }
        return { ok: true, text: formatted, itemCount: formatting.itemCount };
    } catch (error: unknown) {
        if (error instanceof FormatRefusal) {
            return { ok: false, reason: error.message, offset: error.offset };
        }
        throw error;
    }
}

function summarize(language: FormatLanguage, text: string): string {
    const fingerprint = createFingerprint(language);
    fingerprint.write(text);
    return fingerprint.digest();
}
