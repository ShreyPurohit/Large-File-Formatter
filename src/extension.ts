import * as path from 'node:path';
import * as vscode from 'vscode';
import { DocumentFormatting } from './documentFormatting';
import { FileFormatting, activeFile, formatFileToNewFile } from './fileFormatting';
import { WorkerClient } from './worker/client';

let files: FileFormatting | undefined;

export function activate(context: vscode.ExtensionContext): void {
    const workerPath = context.asAbsolutePath(path.join('dist', 'worker', 'formatWorker.js'));
    const client = new WorkerClient(workerPath);
    const formatting = new DocumentFormatting(client);
    // File jobs can take minutes, so they get their own thread and never hold up a save.
    const fileFormatting = new FileFormatting(new WorkerClient(workerPath));
    files = fileFormatting;

    const onActiveEditor = async (minify: boolean): Promise<void> => {
        const editor = vscode.window.activeTextEditor;
        if (editor !== undefined) {
            await formatting.formatEditor(editor, minify);
            return;
        }
        const file = activeFile();
        if (file === undefined) {
            void vscode.window.showWarningMessage('Open a JSON, XML or HTML file first.');
            return;
        }
        const choice = await vscode.window.showWarningMessage(
            'VS Code does not share files above 50 MB with extensions, so this one cannot be changed in the editor. It can be formatted to a new file instead.',
            'Format to New File',
        );
        if (choice !== undefined) {
            await formatFileToNewFile(fileFormatting, file);
        }
    };

    context.subscriptions.push(
        client,
        formatting,
        vscode.commands.registerCommand('large-file-formatter.formatCurrentDocument', () =>
            onActiveEditor(false),
        ),
        vscode.commands.registerCommand('large-file-formatter.minifyCurrentDocument', () =>
            onActiveEditor(true),
        ),
        vscode.commands.registerCommand(
            'large-file-formatter.formatFileToNewFile',
            (source?: vscode.Uri, target?: unknown) =>
                formatFileToNewFile(
                    fileFormatting,
                    source,
                    target instanceof vscode.Uri ? target : undefined,
                ),
        ),
    );
}

/** VS Code waits for this when a window closes, which leaves time to remove unfinished files. */
export async function deactivate(): Promise<void> {
    await files?.dispose();
}
