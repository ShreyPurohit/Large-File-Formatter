import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { FileFormatting } from '../../fileFormatting';
import { CancelledError, WorkerClient } from '../../worker/client';

const EXTENSION = 'iamshreydxv.large-file-formatter';
const FORMAT = 'large-file-formatter.formatCurrentDocument';
const MINIFY = 'large-file-formatter.minifyCurrentDocument';
const TO_FILE = 'large-file-formatter.formatFileToNewFile';

suite('In VS Code', function () {
    this.timeout(60_000);
    let dir: string;
    let count = 0;

    suiteSetup(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lff-host-'));
        const extension = vscode.extensions.getExtension(EXTENSION);
        assert.ok(extension, 'extension not found');
        await extension.activate();
    });

    suiteTeardown(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    });

    teardown(async () => {
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    });

    async function open(extension: string, text: string): Promise<vscode.TextEditor> {
        count += 1;
        const file = path.join(dir, `file${count}${extension}`);
        fs.writeFileSync(file, text);
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        const editor = await vscode.window.showTextDocument(document);
        editor.options = { tabSize: 2, insertSpaces: true };
        return editor;
    }

    const normalized = (text: string): string => text.replace(/\r\n/g, '\n');

    test('the command uses this formatter even when another one is the default', async () => {
        const config = vscode.workspace.getConfiguration('editor', { languageId: 'json' });
        await config.update(
            'defaultFormatter',
            'vscode.json-language-features',
            vscode.ConfigurationTarget.Global,
            true,
        );
        try {
            const editor = await open('.json', '{"a":[],"b":1}');
            await vscode.commands.executeCommand(FORMAT);
            assert.strictEqual(
                normalized(editor.document.getText()),
                '{\n  "a": [],\n  "b": 1\n}\n',
            );
        } finally {
            await config.update(
                'defaultFormatter',
                undefined,
                vscode.ConfigurationTarget.Global,
                true,
            );
        }
    });

    test('formats XML without changing CDATA', async () => {
        const editor = await open('.xml', '<d><n><![CDATA[x]]></n></d>');
        await vscode.commands.executeCommand(FORMAT);
        assert.strictEqual(
            normalized(editor.document.getText()),
            '<d>\n  <n><![CDATA[x]]></n>\n</d>\n',
        );
    });

    test('leaves refused and unsupported documents untouched', async () => {
        for (const [extension, text] of [
            ['.json', '{"a": NaN, "b": 1}'],
            ['.xml', '<a><b></a>'],
            ['.txt', '{"a":1}'],
        ]) {
            const editor = await open(extension, text);
            await vscode.commands.executeCommand(FORMAT);
            assert.strictEqual(editor.document.getText(), text);
            assert.strictEqual(editor.document.isDirty, false);
        }
    });

    test('keeps the cursor on the same text, for small and large documents', async () => {
        for (const rows of [50, 160, 240, 20_000]) {
            const values = Array.from({ length: rows }, (_, i) => ({
                id: i,
                name: i === rows / 2 ? 'MARKER' : 'row',
            }));
            const editor = await open('.json', JSON.stringify(values));
            const { document } = editor;
            const at = document.positionAt(document.getText().indexOf('MARKER'));
            editor.selection = new vscode.Selection(at, at);
            await vscode.commands.executeCommand(FORMAT);
            assert.ok(document.lineCount > rows);
            assert.strictEqual(
                document.offsetAt(editor.selection.active),
                document.getText().indexOf('MARKER'),
            );
        }
    });

    test('provides edits to Format Document and Format Selection', async () => {
        const editor = await open('.xml', '<r>\n  <a><b/></a>\n</r>\n');
        const { document } = editor;
        const options = { tabSize: 2, insertSpaces: true };
        const whole = await vscode.commands.executeCommand<vscode.TextEdit[]>(
            'vscode.executeFormatDocumentProvider',
            document.uri,
            options,
        );
        assert.ok(whole.length > 0);
        const line = document.lineAt(1).range;
        const selection = await vscode.commands.executeCommand<vscode.TextEdit[]>(
            'vscode.executeFormatRangeProvider',
            document.uri,
            line,
            options,
        );
        const edit = new vscode.WorkspaceEdit();
        edit.set(document.uri, selection);
        await vscode.workspace.applyEdit(edit);
        assert.strictEqual(normalized(document.getText()), '<r>\n  <a>\n    <b/>\n  </a>\n</r>\n');
    });

    test('formatting twice does not modify the document', async () => {
        const editor = await open('.xml', '<a>\r\n  <b/>\r\n</a>\r\n');
        await vscode.commands.executeCommand(FORMAT);
        assert.strictEqual(editor.document.isDirty, false);
    });

    test('minifies, keeps comments, and can be undone', async () => {
        const text = '{\n  "a": 1, // one\n  "b": [1, 2]\n}\n';
        const editor = await open('.jsonc', text);
        await vscode.commands.executeCommand(MINIFY);
        assert.strictEqual(normalized(editor.document.getText()), '{"a":1,// one\n"b":[1,2]}');
        // Undo acts on the focused editor, which another window may have taken.
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(normalized(editor.document.getText()), text);
    });

    test('formats a file above the 50 MB limit into a new file', async () => {
        const input = path.join(dir, 'huge.xml');
        const output = path.join(dir, 'huge.formatted.xml');
        const row = '<row><id>1</id><v><![CDATA[ x ]]></v></row>';
        const rows = Math.ceil((51 * 1024 * 1024) / row.length);
        const source = `<rows>${row.repeat(rows)}</rows>`;
        fs.writeFileSync(input, source);
        await vscode.commands.executeCommand(
            TO_FILE,
            vscode.Uri.file(input),
            vscode.Uri.file(output),
        );
        const formatted = fs.readFileSync(output, 'latin1');
        assert.ok(formatted.startsWith('<rows>\n    <row>\n        <id>1</id>\n'));
        assert.strictEqual(formatted.split('<![CDATA[ x ]]>').length - 1, rows);
        assert.strictEqual(fs.statSync(input).size, source.length);
        assert.deepStrictEqual(
            fs.readdirSync(dir).filter((name) => name.endsWith('.partial')),
            [],
        );
    });

    test('finishes formatting after switching to another tab', async () => {
        const editor = await open('.json', `[${'1,'.repeat(1_000_000)}1]`);
        const { document } = editor;
        const formatting = vscode.commands.executeCommand(FORMAT);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.strictEqual(document.lineCount, 1, 'formatting finished before the switch');
        const other = path.join(dir, 'other.json');
        fs.writeFileSync(other, '[1]');
        await vscode.window.showTextDocument(vscode.Uri.file(other), { preview: false });
        await formatting;
        assert.strictEqual(document.lineCount, 1_000_004);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        await vscode.window.showTextDocument(document);
    });

    test('does not make a new file from an outdated version on disk', async () => {
        const editor = await open('.json', '{"old":1}');
        const output = path.join(dir, 'outdated.json');
        await editor.edit((edit) => edit.replace(new vscode.Range(0, 2, 0, 5), 'new'));
        const run = () =>
            vscode.commands.executeCommand(TO_FILE, editor.document.uri, vscode.Uri.file(output));
        await run();
        assert.ok(!fs.existsSync(output));
        await editor.document.save();
        await run();
        assert.match(fs.readFileSync(output, 'utf8'), /"new": 1/);
    });

    test('a long file job does not hold up documents', async () => {
        const input = path.join(dir, 'long.json');
        const output = path.join(dir, 'long.formatted.json');
        fs.writeFileSync(input, `[${'1,'.repeat(15_000_000)}1]`);
        const job = vscode.commands.executeCommand(
            TO_FILE,
            vscode.Uri.file(input),
            vscode.Uri.file(output),
        );
        const editor = await open('.json', JSON.stringify(Array(100_000).fill(1)));
        await vscode.commands.executeCommand(FORMAT);
        assert.ok(editor.document.lineCount > 100_000);
        assert.ok(!fs.existsSync(output), 'the file job finished first');
        await job;
        assert.ok(fs.existsSync(output));
    });

    test('stopping a file job removes the unfinished file', async () => {
        const input = path.join(dir, 'stopped.json');
        fs.writeFileSync(input, `[${'1,'.repeat(15_000_000)}1]`);
        const request = {
            kind: 'file' as const,
            input,
            output: path.join(dir, 'stopped.out'),
            temporary: path.join(dir, 'stopped.partial'),
            options: { indentUnit: '  ', insertFinalNewline: true, minify: false },
        };
        const worker = path.resolve(__dirname, '..', '..', 'worker', 'formatWorker.js');
        const files = new FileFormatting(new WorkerClient(worker));
        const sizeWhenStopped = new Promise<number>((resolve, reject) => {
            files
                .run(request, new AbortController().signal, () => {
                    if (fs.existsSync(request.temporary)) {
                        resolve(fs.statSync(request.temporary).size);
                    }
                })
                .then(
                    () => reject(new Error('the job was not stopped')),
                    (error: unknown) => assert.ok(error instanceof CancelledError),
                );
        });
        await sizeWhenStopped;
        await files.dispose();
        assert.ok(!fs.existsSync(request.temporary));
        assert.ok(!fs.existsSync(request.output));
    });

    test('never overwrites the original', async () => {
        const input = path.join(dir, 'same.json');
        fs.writeFileSync(input, '[1]');
        await vscode.commands.executeCommand(
            TO_FILE,
            vscode.Uri.file(input),
            vscode.Uri.file(input),
        );
        assert.strictEqual(fs.readFileSync(input, 'utf8'), '[1]');
    });
});
