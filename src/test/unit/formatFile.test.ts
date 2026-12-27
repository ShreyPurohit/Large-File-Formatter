import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { formatText } from '../../engine/format';
import { CancelledError, WorkerClient } from '../../worker/client';
import { formatFile } from '../../worker/formatFile';
import { FileOutcome, FileRequest } from '../../worker/protocol';
import { dataDir, pretty } from './helpers';

const options = { indentUnit: '  ', insertFinalNewline: true, minify: false };

suite('Formatting to a new file', () => {
    let dir: string;
    setup(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lff-'));
    });
    teardown(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const requestFor = (input: string): FileRequest => ({
        kind: 'file',
        input,
        output: path.join(dir, 'out'),
        temporary: path.join(dir, 'out.partial'),
        options,
    });
    const run = (content: Buffer | string): { outcome: FileOutcome; output: Buffer | null } => {
        const input = path.join(dir, 'in');
        fs.writeFileSync(input, content);
        const outcome = formatFile(requestFor(input), () => {});
        assert.deepStrictEqual(fs.readFileSync(input), Buffer.from(content), 'input changed');
        assert.ok(!fs.existsSync(path.join(dir, 'out.partial')), 'temporary file left behind');
        const output = path.join(dir, 'out');
        return { outcome, output: fs.existsSync(output) ? fs.readFileSync(output) : null };
    };

    test('gives the same result as formatting in the editor, across chunk borders', () => {
        for (const [language, name] of [
            ['json', 'largeJSON.json'],
            ['xml', 'largeXML.xml'],
        ] as const) {
            const text = fs.readFileSync(path.join(dataDir, name), 'utf8');
            const { outcome, output } = run(text);
            // Git may check the fixtures out with either line ending; files keep the one they start with.
            const eol = text.slice(0, 1000).includes('\r\n') ? '\r\n' : '\n';
            const expected = formatText(language, text, {
                ...pretty,
                eol,
                insertFinalNewline: true,
            });
            assert.ok(outcome.ok && expected.ok);
            assert.ok(output !== null && output.toString('utf8') === expected.text);
            assert.strictEqual(outcome.itemCount, expected.itemCount);
            fs.rmSync(path.join(dir, 'out'));
        }
    });

    test('handles tokens longer than a chunk', () => {
        const long = 'é'.repeat(5_000_000);
        const { output } = run(`["${long}",1]`);
        assert.ok(output?.toString('utf8') === `[\n  "${long}",\n  1\n]\n`);
    });

    test('keeps byte order marks, line endings and other encodings', () => {
        const bom = Buffer.from([0xef, 0xbb, 0xbf]);
        assert.deepStrictEqual(
            run(Buffer.concat([bom, Buffer.from('<a>\r\n<b/></a>')])).output,
            Buffer.concat([bom, Buffer.from('<a>\r\n  <b/>\r\n</a>\r\n')]),
        );
        const latin1 = Buffer.from(
            '<?xml version="1.0" encoding="ISO-8859-1"?><a><b>caf\u00e9\u00a0</b></a>',
            'latin1',
        );
        assert.ok(run(latin1).output?.includes(Buffer.from('<b>caf\u00e9\u00a0</b>', 'latin1')));
    });

    test('writes nothing when the content is refused, and gives the line', () => {
        const { outcome, output } = run('{\n"a": 1,\n"b": héllo\n}');
        assert.ok(!outcome.ok);
        assert.strictEqual(outcome.line, 3);
        assert.match(outcome.reason, /héllo/);
        assert.strictEqual(output, null);
        assert.ok(!run(Buffer.from('\ufeff<a/>', 'utf16le')).outcome.ok);
        assert.ok(!run(Buffer.from('<a/>', 'utf16le')).outcome.ok);
        assert.ok(!run('').outcome.ok);
        assert.ok(!run('<a><b></a>').outcome.ok);
    });

    test('keeps an existing output when formatting is refused', () => {
        fs.writeFileSync(path.join(dir, 'out'), 'precious');
        assert.strictEqual(run('[oops]').output?.toString(), 'precious');
    });

    test('can be cancelled without leaving a result', async () => {
        const input = path.join(dir, 'in');
        fs.writeFileSync(input, `[${'1,'.repeat(20_000_000)}1]`);
        const client = new WorkerClient(
            path.resolve(__dirname, '..', '..', 'worker', 'formatWorker.js'),
        );
        const abort = new AbortController();
        const job = client.run(requestFor(input), abort.signal, () => abort.abort());
        await assert.rejects(job, CancelledError);
        assert.ok(!fs.existsSync(path.join(dir, 'out')));
        client.dispose();
    });
});
