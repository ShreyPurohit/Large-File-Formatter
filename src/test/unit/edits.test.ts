import * as assert from 'assert';
import { MAX_SEPARATE_EDITS, TextOffsetEdit, mapOffset, whitespaceEdits } from '../../engine/edits';
import { formatToEdits } from '../../engine/formatEdits';
import { FormatLanguage } from '../../engine/types';
import { pretty } from './helpers';

function apply(text: string, edits: readonly TextOffsetEdit[]): string {
    return [...edits]
        .reverse()
        .reduce((result, e) => result.slice(0, e.start) + e.newText + result.slice(e.end), text);
}

suite('Edits', () => {
    test('touch only whitespace and reproduce the formatted text', () => {
        for (const [from, to] of [
            ['{"a":1}', '{\n  "a": 1\n}\n'],
            ['  [1 , 2]  ', '[\n  1,\n  2\n]'],
            ['same', 'same'],
            ['', ''],
            ['a b', 'a b'],
        ]) {
            const edits = whitespaceEdits(from, to);
            assert.strictEqual(apply(from, edits), to);
            for (const edit of edits) {
                assert.match(from.slice(edit.start, edit.end) + edit.newText, /^[ \t\r\n]*$/);
            }
        }
        assert.deepStrictEqual(whitespaceEdits('[1]', '[1]'), []);
    });

    test('collapse into one edit when there are very many', () => {
        const text = JSON.stringify(Array(MAX_SEPARATE_EDITS + 10).fill(1));
        const formatted = JSON.stringify(JSON.parse(text), null, 2);
        const edits = whitespaceEdits(text, formatted);
        assert.strictEqual(edits.length, 1);
        assert.strictEqual(apply(text, edits), formatted);
    });

    test('map a position to the same character', () => {
        const text = '{"a":1,"marker":2}';
        const formatted = JSON.stringify(JSON.parse(text), null, 2);
        assert.strictEqual(
            mapOffset(text, formatted, text.indexOf('marker')),
            formatted.indexOf('marker'),
        );
        assert.strictEqual(mapOffset(text, formatted, text.length), formatted.length);
    });
});

suite('Selections', () => {
    const select = (language: FormatLanguage, text: string, part: string) => {
        const start = text.indexOf(part);
        const outcome = formatToEdits(language, text, pretty, { start, end: start + part.length });
        return outcome.ok ? apply(text, outcome.edits) : null;
    };

    test('format one value or element and align it with its line', () => {
        assert.strictEqual(
            select('json', '{\n    "a": [1,{"b":2}],\n    "c":3\n}', ' [1,{"b":2}]'),
            '{\n    "a": [\n      1,\n      {\n        "b": 2\n      }\n    ],\n    "c":3\n}',
        );
        assert.strictEqual(
            select('xml', '<r>\n  <a><b/></a><c><d/></c>\n</r>', '<a><b/></a>'),
            '<r>\n  <a>\n    <b/>\n  </a><c><d/></c>\n</r>',
        );
    });

    test('are refused inside strings, comments, CDATA and preserved areas', () => {
        for (const [language, text, part] of [
            ['json', '{"a":"x [1,2] y"}', '[1,2]'],
            ['json', '// [1,2]\n[3]', '[1,2]'],
            ['json', '[12,3]', '2'],
            ['json', '{"a":1,"b":2}', '"a":1'],
            ['json', '[1,2]', '1,2'],
            ['xml', '<r><![CDATA[<a><b/></a>]]></r>', '<a><b/></a>'],
            ['xml', '<r><!-- <a><b/></a> --></r>', '<a><b/></a>'],
            ['xml', '<r xml:space="preserve"><a><b/></a></r>', '<a><b/></a>'],
            ['xml', '<r>x <a/> <b/></r>', '<a/> <b/>'],
            ['xml', '<r><a><b/></a></r>', '<a><b/>'],
        ] as [FormatLanguage, string, string][]) {
            assert.strictEqual(select(language, text, part), null, text);
        }
    });

    test('do nothing when blank', () => {
        assert.strictEqual(select('json', '[1,  2]', '  '), '[1,  2]');
    });
});
