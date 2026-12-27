import * as assert from 'assert';
import * as path from 'path';
import { formatText } from '../../engine/format';
import { FormatLanguage, LayoutOptions } from '../../engine/types';

export const dataDir = path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'data');

export const pretty: LayoutOptions = {
    indentUnit: '  ',
    eol: '\n',
    linePrefix: '',
    insertFinalNewline: false,
    minify: false,
};
export const minified: LayoutOptions = { ...pretty, minify: true };

/** Formats and checks what must hold for every document: content kept, second run a no-op. */
export function format(language: FormatLanguage, text: string, options = pretty): string {
    const outcome = formatText(language, text, options);
    assert.ok(outcome.ok, `refused: ${outcome.ok ? '' : outcome.reason}\n${text.slice(0, 200)}`);
    assert.strictEqual(withoutWhitespace(outcome.text), withoutWhitespace(text));
    const again = formatText(language, outcome.text, options);
    assert.ok(again.ok && again.text === outcome.text, `not stable:\n${outcome.text}`);
    return outcome.text;
}

export function refusal(
    language: FormatLanguage,
    text: string,
): { reason: string; offset: number } {
    const outcome = formatText(language, text, pretty);
    assert.ok(!outcome.ok, `expected a refusal for ${text}`);
    return outcome;
}

export function withoutWhitespace(text: string): string {
    return text.replace(/[ \t\r\n]/g, '');
}

/** Repeatable pseudo-random numbers, so a failure can be reproduced. */
export function randomizer(seed: number): (limit: number) => number {
    let state = seed;
    return (limit) => {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
        return state % limit;
    };
}
