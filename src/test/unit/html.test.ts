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

suite('HTML', () => {
    test('indents block structure', () => {
        assert.strictEqual(
            format(
                'html',
                '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Hi</title></head><body><div><p>a</p><hr></div></body></html>',
            ),
            [
                '<!DOCTYPE html>',
                '<html>',
                '  <head>',
                '    <meta charset="utf-8">',
                '    <title>Hi</title>',
                '  </head>',
                '  <body>',
                '    <div>',
                '      <p>a</p>',
                '      <hr>',
                '    </div>',
                '  </body>',
                '</html>',
            ].join('\n'),
        );
    });

    test('never changes whitespace around inline content', () => {
        for (const html of [
            '<span>a</span><span>b</span>',
            '<p>Hello <strong>world</strong>!</p>',
            '<button><i></i><span>Go</span></button>',
            '<div><img src="a"><img src="b"></div>',
            '<div><my-tag></my-tag><p>x</p></div>',
            '<div>\u00a0</div>',
            '<p>a<span><script>x</script></span>b</p>',
            '<p>Price:<span itemscope><meta itemprop="p" content="1"></span>5</p>',
            'x<a><template></template></a>y',
            '<div><a><div>x</div></a></div>',
            '<p>a < b and c > d</p>',
            '<p>1 <</p>',
        ]) {
            assert.strictEqual(format('html', html), html);
        }
    });

    test('preserves pre, textarea, scripts and preserving styles', () => {
        for (const html of [
            '<pre><code>  x\n    y</code></pre>',
            '<pre><div>a</div>\n<div>b</div></pre>',
            '<textarea>  </textarea>',
            '<textarea><b></textarea>',
            '<script>if (a < b && c > d) {}</script>',
            '<SCRIPT>\nlet a = "</div>";\n</SCRIPT >',
            '<div style="white-space: pre-wrap"><p>a</p>  <p>b</p></div>',
        ]) {
            assert.strictEqual(format('html', html), html);
        }
    });

    test('leaves lists with implied closing tags alone and does not grow', () => {
        const html = `<ul>${'<li><a href="#">x</a>\n'.repeat(4000)}</ul>`;
        assert.strictEqual(format('html', html), html);
        for (const text of [
            '<ul><li>a<li>b</ul>',
            '<table><tr><td>1<td>2<tr><td>3</table>',
            '<dl><dt>a<dd>b<dt>c</dl>',
            '<p>one<p>two<div>three</div>',
            '<select><option>a<option>b</select>',
            '<html><head><title>t</title><body><p>x</p>',
        ]) {
            format('html', text);
        }
    });

    test('copes with stray tags, odd attributes and bogus comments', () => {
        for (const html of [
            '<div></span></div>',
            "<p title=it's>x</p>",
            '<b><i>x</b></i>',
            '<!--[if IE]><p><![endif]--><div><p>x</p></div>',
            '<!-->x',
            '<?php echo 1 ?><div></div>',
            '</ >x',
            '<svg><path d=""/><text> a </text></svg>',
        ]) {
            format('html', html);
        }
    });

    test('ignores the slash in tags that browsers keep open', () => {
        for (const html of [
            '<pre/><div><div>a</div><div>b</div></div></pre>',
            '<pre class=x/><div><p>a</p><p>b</p></div></pre>',
            '<textarea/><div><p>a</p></div></textarea>',
        ]) {
            assert.strictEqual(format('html', html), html);
        }
        assert.strictEqual(
            format('html', '<div><hr/><p><svg><title/><path/></svg></p><div><p>b</p></div></div>'),
            '<div>\n  <hr/>\n  <p><svg><title/><path/></svg></p>\n  <div>\n    <p>b</p>\n  </div>\n</div>',
        );
    });

    test('refuses markup that ends mid-tag', () => {
        assert.strictEqual(refusal('html', '<div><script>x').offset, 5);
        refusal('html', '<div class="a');
        refusal('html', '<!-- open');
    });

    test('minifies only between blocks', () => {
        assert.strictEqual(
            format('html', '<div>\n  <p>a <b>b</b> </p>\n  <hr>\n</div>\n', minified),
            '<div><p>a <b>b</b> </p><hr></div>',
        );
    });

    test('formats the sample page and survives damaged fragments', () => {
        const source = fs.readFileSync(path.join(dataDir, 'sample-large.html'), 'utf8');
        format('html', source);
        const random = randomizer(3);
        for (let i = 0; i < 1000; i++) {
            const start = random(source.length - 3000);
            const fragment = source.slice(start, start + 200 + random(2800));
            const outcome = formatText('html', fragment, pretty);
            if (outcome.ok) {
                assert.strictEqual(withoutWhitespace(outcome.text), withoutWhitespace(fragment));
                format('html', fragment);
            }
        }
    });
});
