import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { formatSize, indentUnitOf } from './documentFormatting';
import { readSettings } from './settings';
import { CancelledError, WorkerClient } from './worker/client';
import { FileOutcome, FileRequest } from './worker/protocol';

/** Runs file jobs and makes sure an interrupted one leaves nothing behind. */
export class FileFormatting {
    private readonly running = new Set<Promise<unknown>>();

    public constructor(private readonly client: WorkerClient) {}

    /** Stops running jobs and waits until their unfinished files are gone. */
    public async dispose(): Promise<void> {
        await this.client.dispose();
        await Promise.allSettled(this.running);
    }

    public async run(
        request: FileRequest,
        signal: AbortSignal,
        onProgress: (fraction: number) => void,
    ): Promise<FileOutcome> {
        const job = this.client.run(request, signal, onProgress).catch(async (error: unknown) => {
            // The worker cleans up after itself unless it was stopped part-way.
            await fs.rm(request.temporary, { force: true }).catch(() => undefined);
            throw error;
        });
        this.running.add(job);
        try {
            return await job;
        } finally {
            this.running.delete(job);
        }
    }
}

/** Formats a file on disk into a new file. Works above VS Code's 50 MB limit for extensions. */
export async function formatFileToNewFile(
    formatting: FileFormatting,
    source: vscode.Uri | undefined,
    target?: vscode.Uri,
): Promise<void> {
    const input = source ?? activeFile() ?? (await pickSource());
    if (input === undefined) {
        return;
    }
    if (input.scheme !== 'file') {
        void vscode.window.showWarningMessage('Only files on disk can be formatted to a new file.');
        return;
    }
    if (/\.html?$/i.test(input.path)) {
        void vscode.window.showWarningMessage(
            'Formatting to a new file supports JSON and XML. Open HTML files and format them in the editor.',
        );
        return;
    }
    if (hasUnsavedChanges(input)) {
        void vscode.window.showWarningMessage(
            `${path.basename(input.fsPath)} has unsaved changes. Save it first, because the new file is made from the version on disk.`,
        );
        return;
    }
    const output =
        target ??
        (await vscode.window.showSaveDialog({
            defaultUri: suggestedOutput(input),
            saveLabel: 'Format',
            title: `Save formatted copy of ${path.basename(input.fsPath)}`,
        }));
    if (output === undefined) {
        return;
    }
    if (output.scheme !== 'file' || (await isSameFile(input.fsPath, output.fsPath))) {
        void vscode.window.showWarningMessage(
            'Choose a different file on disk. The original is never overwritten.',
        );
        return;
    }

    const temporary = `${output.fsPath}.${randomUUID().slice(0, 8)}.partial`;
    const editor = vscode.workspace.getConfiguration('editor', input);
    const request = {
        kind: 'file' as const,
        input: input.fsPath,
        output: output.fsPath,
        temporary,
        options: {
            indentUnit: indentUnitOf({
                tabSize: editor.get<number>('tabSize', 4),
                insertSpaces: editor.get<boolean>('insertSpaces', true),
            }),
            insertFinalNewline: readSettings(input, 'xml').insertFinalNewline,
            minify: false,
        },
    };

    let outcome: FileOutcome;
    try {
        outcome = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `Formatting ${path.basename(input.fsPath)}`,
                cancellable: true,
            },
            (progress, token) => {
                const abort = new AbortController();
                token.onCancellationRequested(() => abort.abort());
                let shown = 0;
                return formatting.run(request, abort.signal, (fraction) => {
                    const percent = Math.floor(fraction * 100);
                    progress.report({ increment: percent - shown, message: `${percent}%` });
                    shown = percent;
                });
            },
        );
    } catch (error: unknown) {
        if (!(error instanceof CancelledError)) {
            const reason = error instanceof Error ? error.message : String(error);
            void vscode.window.showErrorMessage(
                `Formatting failed. The original was not changed: ${reason}`,
            );
        }
        return;
    }

    if (!outcome.ok) {
        const where = outcome.line === null ? '' : ` Line ${outcome.line.toLocaleString()}:`;
        void vscode.window.showWarningMessage(
            `Not formatted, no file was written.${where} ${outcome.reason}`,
        );
        return;
    }
    void vscode.window
        .showInformationMessage(
            `Saved ${path.basename(output.fsPath)} (${formatSize(outcome.bytesWritten)}). ${outcome.itemCount.toLocaleString()} items checked, all unchanged.`,
            'Open',
        )
        .then(async (choice) => {
            if (choice !== undefined) {
                await vscode.commands.executeCommand('vscode.open', output);
            }
        });
}

/** The active file, including one too large for VS Code to share as an editor. */
export function activeFile(): vscode.Uri | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputText ? input.uri : undefined;
}

/** Looks at tabs, because documents above 50 MB are not visible to extensions. */
function hasUnsavedChanges(file: vscode.Uri): boolean {
    return vscode.window.tabGroups.all.some((group) =>
        group.tabs.some(
            ({ input, isDirty }) =>
                isDirty &&
                input instanceof vscode.TabInputText &&
                input.uri.toString() === file.toString(),
        ),
    );
}

async function pickSource(): Promise<vscode.Uri | undefined> {
    const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Format',
        title: 'Choose a JSON or XML file to format',
    });
    return picked?.[0];
}

function suggestedOutput(input: vscode.Uri): vscode.Uri {
    const { dir, name, ext } = path.parse(input.fsPath);
    return vscode.Uri.file(path.join(dir, `${name}.formatted${ext}`));
}

async function isSameFile(a: string, b: string): Promise<boolean> {
    const resolve = (file: string): Promise<string> =>
        fs.realpath(file).catch(() => path.resolve(file));
    const [left, right] = await Promise.all([resolve(a), resolve(b)]);
    // Case is ignored everywhere: refusing a rare valid name is better than losing an original.
    return left.toLowerCase() === right.toLowerCase();
}
