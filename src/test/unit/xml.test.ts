import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { formatText } from '../../engine/format';
import { dataDir, format, minified, pretty, randomizer, refusal } from './helpers';

/**
 * Collects the text of every element that holds text or only whitespace, using a small
 * parser that is independent of the formatter.
 */
function textValues(xml: string): string[] {
    const values: string[] = [];
    const stack: { text: string; hasChild: boolean; hasText: boolean }[] = [
        { text: '', hasChild: false, hasText: false },
    ];
    const token =
        /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<(\/?)[^\s/>]+(?:\s[^>]*?)?(\/?)>|([^<]+)/g;
    for (const match of xml.matchAll(token)) {
        const top = stack[stack.length - 1];
        if (match[1] !== undefined) {
            top.text += match[1];
            top.hasText = true;
        } else if (match[4] !== undefined) {
            top.text += match[4];
            top.hasText ||= /[^ \t\r\n]/.test(match[4]);
        } else if (match[2] === '/') {
            stack.pop();
            if (top.hasText || !top.hasChild) {
                values.push(top.text);
            }
        } else if (match[2] === '') {
            top.hasChild = true;
            if (match[3] === '') {
                stack.push({ text: '', hasChild: false, hasText: false });
            }
        }
    }
    return values;
}

function formatXml(xml: string, options = pretty): string {
    const formatted = format('xml', xml, options);
    assert.deepStrictEqual(textValues(formatted), textValues(xml));
    return formatted;
}

suite('XML', () => {
    test('indents elements that contain only elements', () => {
        assert.strictEqual(
            formatXml('<?xml version="1.0"?><!DOCTYPE r><r><a id="1">text</a><b/><c><d/></c></r>'),
            '<?xml version="1.0"?>\n<!DOCTYPE r>\n<r>\n  <a id="1">text</a>\n  <b/>\n  <c>\n    <d/>\n  </c>\n</r>',
        );
    });

    test('never changes a value', () => {
        for (const xml of [
            '<d><![CDATA[x < y]]></d>',
            '<d> <![CDATA[x]]> </d>',
            '<d>a<![CDATA[x]]><b/></d>',
            '<xsl:text> </xsl:text>',
            '<a>\n</a>',
            '<a>\u00a0</a>',
            '<a>\u3000</a>',
            '<a><!--c--></a>',
            '<a> <?pi x?> </a>',
            '<p>Hi <b>x</b> <i>y</i>!</p>',
            '<p><b>x</b> <i>y</i> tail</p>',
            '<a>&#160;</a>',
        ]) {
            assert.strictEqual(formatXml(xml), xml);
            assert.strictEqual(formatXml(xml, minified), xml);
        }
    });

    test('keeps CDATA inside otherwise indented documents', () => {
        assert.strictEqual(
            formatXml('<r><a><![CDATA[ x ]]></a><b> </b></r>'),
            '<r>\n  <a><![CDATA[ x ]]></a>\n  <b> </b>\n</r>',
        );
    });

    test('honours xml:space', () => {
        assert.strictEqual(
            formatXml(
                '<r><a xml:space="preserve"> <b/> <c xml:space=\'default\'><d/><e/></c></a><f><g/></f></r>',
            ),
            '<r>\n  <a xml:space="preserve"> <b/> <c xml:space=\'default\'>\n      <d/>\n      <e/>\n    </c></a>\n  <f>\n    <g/>\n  </f>\n</r>',
        );
    });

    test('copies markup exactly, including quotes, comments and entities', () => {
        for (const xml of [
            '<a x="1>2" y=\'"\'>t</a>',
            '<!DOCTYPE d [<!-- it\'s [ > --><!ENTITY x "]>">]>\n<d>&x;</d>',
            '<a\n  x="1"\n  y="2"/>',
            '<?xml-stylesheet href="a.xsl"?>\n<a/>',
            '<日本語 属性="値">é</日本語>',
        ]) {
            assert.strictEqual(formatXml(xml), xml);
        }
    });

    test('minifies without touching values', () => {
        assert.strictEqual(
            formatXml('<r>\n  <a> x </a>\n  <!-- c -->\n  <b/>\n</r>\n', minified),
            '<r><a> x </a><!-- c --><b/></r>',
        );
    });

    test('refuses documents that are not well formed and says where', () => {
        const cases: [string, number][] = [
            ['<a><b></a>', 6],
            ['<a>', 0],
            ['<r><a></r>', 6],
            ['</a>', 0],
            ['<a>1 < 2</a>', 5],
            ['<a', 0],
            ['<a <b/>', 0],
            ['<a><!-- x</a>', 3],
            ['<a><![CDATA[x</a>', 3],
            ['<!DOCTYPE d [', 0],
        ];
        for (const [xml, offset] of cases) {
            assert.strictEqual(refusal('xml', xml).offset, offset, xml);
        }
    });

    test('values survive in a large real file', () => {
        formatXml(fs.readFileSync(path.join(dataDir, 'largeXML.xml'), 'utf8'));
    });

    test('random documents keep every value', () => {
        const random = randomizer(11);
        const gaps = ['', '', ' ', '\n', '\r\n  ', '\t'];
        const build = (depth: number): string => {
            let content = '';
            for (let i = random(4); i > 0; i--) {
                content += gaps[random(gaps.length)];
                const kind = random(depth > 4 ? 4 : 9);
                content +=
                    ['text', '<![CDATA[ c ]]>', '<!-- > < -->', '<e a="x > y"/>'][kind] ??
                    build(depth + 1);
            }
            const space = random(12) === 0 ? ' xml:space="preserve"' : '';
            return `<n${space}>${content}${gaps[random(gaps.length)]}</n>`;
        };
        for (let i = 0; i < 1500; i++) {
            const xml = build(0);
            for (const options of [pretty, minified]) {
                const outcome = formatText('xml', xml, options);
                assert.ok(outcome.ok, xml);
                format('xml', xml, options);
            }
        }
    });
});
