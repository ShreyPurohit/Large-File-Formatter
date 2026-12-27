import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { formatText } from '../../engine/format';
import {
    dataDir,
    format,
    minified,
    pretty,
    randomizer,
    refusal,
    withoutWhitespace,
} from './helpers';

function parsed(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return 'invalid';
    }
}

suite('JSON', () => {
    test('matches JSON.stringify on ordinary documents', () => {
        const values = [
            {},
            [],
            [[]],
            [{}],
            { a: [], b: {}, c: [1, 2] },
            [[1, 2], [3]],
            'text',
            -1.5e300,
            null,
            { nested: { x: [], y: [{}] }, s: 'a "quoted" \\ \u2028 value' },
        ];
        for (const value of values) {
            assert.strictEqual(
                format('json', JSON.stringify(value)),
                JSON.stringify(value, null, 2),
            );
            assert.strictEqual(
                format('json', JSON.stringify(value, null, 4), minified),
                JSON.stringify(value),
            );
        }
    });

    test('keeps numbers, escapes and duplicate keys as written', () => {
        assert.strictEqual(
            format('json', '{"id":12345678901234567890,"p":1.0,"e":1E5,"p":2,"u":"\\u0041"}'),
            '{\n  "id": 12345678901234567890,\n  "p": 1.0,\n  "e": 1E5,\n  "p": 2,\n  "u": "\\u0041"\n}',
        );
    });

    test('keeps comments in place', () => {
        assert.strictEqual(
            format(
                'json',
                '// head\n{"a":1, // one\n/* own line */\n"b":[2 /* two */,3]\n// end\n}',
            ),
            '// head\n{\n  "a": 1, // one\n  /* own line */\n  "b": [\n    2 /* two */,\n    3\n  ]\n  // end\n}',
        );
        for (const text of [
            '[// c\n1]',
            '[/*c*/]',
            '{// c\n}',
            '{"a"/*1*/:/*2*/1/*3*/,/*4*/"b":2}// end',
            '{"a":\n// c\n1}',
            '[1\n// "quote\n,2]',
            '[1,/* a\r\n b */2]',
        ]) {
            format('jsonc', text);
            format('jsonc', text, minified);
        }
        assert.strictEqual(format('jsonc', '[1, // c\n 2]', minified), '[1,// c\n2]');
    });

    test('keeps trailing commas', () => {
        assert.strictEqual(format('jsonc', '{"a":[1,],}'), '{\n  "a": [\n    1,\n  ],\n}');
    });

    test('refuses anything it does not understand and says where', () => {
        const cases: [string, string][] = [
            ['{a:1}', 'a'],
            ["{'a':1}", "'"],
            ['[NaN]', 'N'],
            ['[1,undefined]', 'u'],
            ['[.5]', '.'],
            ['[+1]', '+'],
            ['[-Infinity]', '-'],
            ['[0x1F]', '0'],
            ['[01]', '0'],
            ['123abc', '1'],
            ['{"a":tru}', 't'],
            ['{"a":{{value}}}', '{{'],
            ['<<<<<<< HEAD\n{}', '<'],
            ['[1 2]', '2'],
            ['[1,\u00a02]', '\u00a0'],
            ['[1}', '}'],
            ['{"a"}', '}'],
            ['{"a":}', '}'],
            ['{"a":1 "b":2}', '"b"'],
            ['[,1]', ','],
            ['[1,,2]', ',2'],
            ['{"a":[1}', '}'],
            ['["open]', '"'],
            ['["line\nbreak"]', '"'],
            ['[1 /* open', '/'],
            ['[1] / 2', '/'],
            ['{"a":1', '{'],
        ];
        for (const [text, at] of cases) {
            const { offset } = refusal('json', text);
            const start = at === '{{' ? text.indexOf(at) + 1 : text.indexOf(at);
            assert.strictEqual(offset, start, text);
        }
        assert.match(refusal('json', '{"a":1}\n{"b":2}').reason, /JSON Lines/);
        refusal('json', '// only a comment');
    });

    test('a stray character is refused or kept, never dropped', () => {
        const base = JSON.stringify({
            a: [1, 2, { b: 'text', c: null }],
            d: { e: true, f: -1.5e3 },
        });
        for (let i = 0; i <= base.length; i++) {
            for (const stray of ["'", 'x', '/', '#', '\u00a0', ',', '"', '0', '\\']) {
                const text = base.slice(0, i) + stray + base.slice(i);
                const outcome = formatText('json', text, pretty);
                if (outcome.ok) {
                    assert.strictEqual(withoutWhitespace(outcome.text), withoutWhitespace(text));
                    assert.deepStrictEqual(parsed(outcome.text), parsed(text));
                }
            }
        }
    });

    test('damaged fragments of a real file are never altered', () => {
        const source = fs.readFileSync(path.join(dataDir, 'largeJSON.json'), 'utf8');
        const random = randomizer(7);
        for (let i = 0; i < 1500; i++) {
            const start = random(source.length - 3000);
            const fragment = source.slice(start, start + 200 + random(2800));
            const outcome = formatText('json', fragment, pretty);
            if (outcome.ok) {
                assert.strictEqual(withoutWhitespace(outcome.text), withoutWhitespace(fragment));
            }
        }
    });

    test('formats the large fixture exactly like JSON.stringify', () => {
        const source = fs.readFileSync(path.join(dataDir, 'largeJSON.json'), 'utf8');
        assert.strictEqual(format('json', source), JSON.stringify(JSON.parse(source), null, 2));
    });

    test('leaves blank documents alone and honours layout options', () => {
        assert.strictEqual(format('json', ''), '');
        assert.strictEqual(format('json', ' \n'), ' \n');
        assert.strictEqual(
            format('json', '[1]', { ...pretty, eol: '\r\n', insertFinalNewline: true }),
            '[\r\n  1\r\n]\r\n',
        );
        const selected = formatText('json', '[1]', { ...pretty, linePrefix: '\t' });
        assert.ok(selected.ok && selected.text === '[\n\t  1\n\t]');
    });
});
