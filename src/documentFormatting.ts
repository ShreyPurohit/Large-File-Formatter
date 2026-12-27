import * as path from 'node:path';
import * as vscode from 'vscode';
import { TextOffsetEdit, mapOffset } from './engine/edits';
import { EditOutcome, TextRange, formatToEdits } from './engine/formatEdits';
import { FormatLanguage, LayoutOptions } from './engine/types';
import { ReportedProblems } from './reportedProblems';
import { Settings, readSettings } from './settings';
import { CancelledError, WorkerClient, WorkerFailedError } from './worker/client';
import { TextRequest } from './worker/protocol';

export const LANGUAGES: readonly FormatLanguage[] = ['json', 'jsonc', 'xml', 'html'];

/** Selections in HTML depend on surrounding styles and tags, so they are not offered. */
const RANGE_LANGUAGES: readonly FormatLanguage[] = ['json', 'jsonc', 'xml'];

/** If the worker is unavailable, documents up to this size are still formatted in place. */
const INLINE_FALLBACK_LENGTH = 2 * 1024 * 1024;

const PROGRESS_LENGTH = 1024 * 1024;

type Request = Pick<TextRequest, 'range'> & { readonly minify: boolean };

export function isSupported(languageId: string): languageId is FormatLanguage {
    return (LANGUAGES as readonly string[]).includes(languageId);
}

export class DocumentFormatting implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];
    private readonly reported = new ReportedProblems();

    public constructor(private readonly client: WorkerClient) {
        for (const language of LANGUAGES) {
            this.disposables.push(
                vscode.languages.registerDocumentFormattingEditProvider(language, {
                    provideDocumentFormattingEdits: (document, options, token) =>
                        this.provide(document, options, token),
                }),
            );
        }
        for (const language of RANGE_LANGUAGES) {
            this.disposables.push(
                vscode.languages.registerDocumentRangeFormattingEditProvider(language, {
                    provideDocumentRangeFormattingEdits: (document, range, options, token) =>
                        this.provide(document, options, token, {
                            start: document.offsetAt(range.start),
                            end: document.offsetAt(range.end),
                        }),
                }),
            );
        }
        this.disposables.push(
            vscode.workspace.onDidCloseTextDocument((document) =>
                this.reported.clear(document.uri.toString()),
            ),
        );
    }

    public dispose(): void {
        vscode.Disposable.from(...this.disposables).dispose();
    }

    /** Formats or minifies an open editor directly, whichever formatter is the default. */
    public async formatEditor(editor: vscode.TextEditor, minify: boolean): Promise<void> {
        const { document } = editor;
        if (!isSupported(document.languageId)) {
            void vscode.window.showWarningMessage(
                `Large File Formatter supports JSON, JSONC, XML and HTML, but this file is "${document.languageId}". You can change the language mode in the status bar.`,
            );
            return;
        }
        const options = { ...editor.options } as vscode.FormattingOptions;
        const text = document.getText();
        const { version } = document;
        const isLarge = text.length >= PROGRESS_LENGTH;
        const outcome = await vscode.window.withProgress(
            {
                location: isLarge
                    ? vscode.ProgressLocation.Notification
                    : vscode.ProgressLocation.Window,
                title: `${minify ? 'Minifying' : 'Formatting'} ${path.basename(document.fileName)}`,
                cancellable: isLarge,
            },
            (_progress, token) => this.compute(document, text, options, token, { minify }),
        );
        if (outcome === null) {
            return;
        }
        if (!outcome.ok) {
            this.report(document, outcome, true);
            return;
        }
        if (outcome.edits.length === 0) {
            return;
        }
        if (document.isClosed || document.version !== version) {
            void vscode.window.showWarningMessage(
                'Not formatted: the document was changed or closed in the meantime. Please try again.',
            );
            return;
        }
        // The user may have moved to another tab, which makes the original editor unusable.
        const visible = vscode.window.visibleTextEditors;
        const current = visible.includes(editor)
            ? editor
            : visible.find((candidate) => candidate.document === document);
        const applied =
            current === undefined
                ? await applyInBackground(document, outcome.edits)
                : await this.applyInEditor(current, text, outcome.edits);
        if (!applied) {
            void vscode.window.showWarningMessage(
                'Not formatted: the editor did not accept the change. Is the file read-only?',
            );
        }
    }

    private async applyInEditor(
        editor: vscode.TextEditor,
        text: string,
        edits: readonly TextOffsetEdit[],
    ): Promise<boolean> {
        const { document } = editor;
        // One large edit would leave the cursor at its end, so note where it belongs.
        const target =
            edits.length === 1 && editor.selections.length === 1
                ? this.selectionAfter(editor, text, edits[0])
                : null;
        const applied = await editor.edit((builder) => {
            for (const edit of edits) {
                builder.replace(toRange(document, edit), edit.newText);
            }
        });
        if (applied && target !== null) {
            editor.selection = new vscode.Selection(
                document.positionAt(target.anchor),
                document.positionAt(target.active),
            );
            editor.revealRange(
                editor.selection,
                vscode.TextEditorRevealType.InCenterIfOutsideViewport,
            );
        }
        return applied;
    }

    private async provide(
        document: vscode.TextDocument,
        options: vscode.FormattingOptions,
        token: vscode.CancellationToken,
        range?: TextRange,
    ): Promise<vscode.TextEdit[]> {
        const outcome = await this.compute(document, document.getText(), options, token, {
            minify: false,
            range,
        });
        if (outcome === null) {
            return [];
        }
        if (!outcome.ok) {
            if (range === undefined) {
                this.report(document, outcome, false);
            } else {
                // VS Code also formats ranges by itself, for example on paste, so stay quiet.
                vscode.window.setStatusBarMessage(`Not formatted: ${outcome.reason}`, 8000);
            }
            return [];
        }
        return outcome.edits.map((edit) =>
            vscode.TextEdit.replace(toRange(document, edit), edit.newText),
        );
    }

    /** Returns null when cancelled or when a failure has already been shown. */
    private async compute(
        document: vscode.TextDocument,
        text: string,
        options: vscode.FormattingOptions,
        token: vscode.CancellationToken,
        { minify, range }: Request,
    ): Promise<EditOutcome | null> {
        const language = document.languageId as FormatLanguage;
        const settings = readSettings(document, language);
        const layout = toLayout(document, options, settings, minify);
        const startedAt = performance.now();
        let outcome: EditOutcome;
        if (text.length < settings.workerThresholdBytes) {
            outcome = formatToEdits(language, text, layout, range);
        } else {
            const abort = new AbortController();
            const listener = token.onCancellationRequested(() => abort.abort());
            if (token.isCancellationRequested) {
                abort.abort();
            }
            try {
                outcome = await this.client.run(
                    { kind: 'text', language, text, options: layout, range },
                    abort.signal,
                );
            } catch (error: unknown) {
                if (error instanceof CancelledError) {
                    return null;
                }
                if (!(error instanceof WorkerFailedError)) {
                    throw error;
                }
                if (text.length > INLINE_FALLBACK_LENGTH) {
                    void vscode.window.showErrorMessage(
                        `Formatting failed and the document was not changed: ${error.message}`,
                    );
                    return null;
                }
                console.warn(`Large File Formatter worker failed: ${error.message}`);
                outcome = formatToEdits(language, text, layout, range);
            } finally {
                listener.dispose();
            }
        }
        if (outcome.ok) {
            this.reported.clear(document.uri.toString());
            if (settings.showFormatTiming) {
                const elapsed = Math.round(performance.now() - startedAt);
                void vscode.window.showInformationMessage(
                    `Formatted ${formatSize(text.length)} in ${elapsed} ms. ${outcome.itemCount.toLocaleString()} items checked, all unchanged.`,
                );
            }
        }
        return outcome;
    }

    private report(
        document: vscode.TextDocument,
        refusal: { readonly reason: string; readonly offset: number },
        always: boolean,
    ): void {
        const position = document.positionAt(refusal.offset);
        const message = `Not formatted, nothing was changed. Line ${position.line + 1}, column ${position.character + 1}: ${refusal.reason}`;
        const isNew = this.reported.isNew(
            document.uri.toString(),
            refusal.reason,
            position.line,
            position.character,
        );
        if (!always && !isNew) {
            return;
        }
        void vscode.window.showWarningMessage(message, 'Go to Problem').then(async (choice) => {
            if (choice !== undefined) {
                await vscode.window.showTextDocument(document, {
                    selection: new vscode.Range(position, position),
                });
            }
        });
    }

    private selectionAfter(
        editor: vscode.TextEditor,
        text: string,
        edit: TextOffsetEdit,
    ): { anchor: number; active: number } {
        const formatted = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
        const map = (position: vscode.Position): number =>
            mapOffset(text, formatted, editor.document.offsetAt(position));
        return { anchor: map(editor.selection.anchor), active: map(editor.selection.active) };
    }
}

export function indentUnitOf(options: vscode.FormattingOptions): string {
    const size = Number(options.tabSize);
    return options.insertSpaces
        ? ' '.repeat(Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 4)
        : '\t';
}

export function formatSize(length: number): string {
    return length < 1024 * 1024
        ? `${(length / 1024).toFixed(1)} KB`
        : `${(length / (1024 * 1024)).toFixed(1)} MB`;
}

function toLayout(
    document: vscode.TextDocument,
    options: vscode.FormattingOptions,
    settings: Settings,
    minify: boolean,
): LayoutOptions {
    return {
        indentUnit: indentUnitOf(options),
        eol: document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
        linePrefix: '',
        insertFinalNewline: settings.insertFinalNewline && !minify,
        minify,
    };
}

async function applyInBackground(
    document: vscode.TextDocument,
    edits: readonly TextOffsetEdit[],
): Promise<boolean> {
    const change = new vscode.WorkspaceEdit();
    change.set(
        document.uri,
        edits.map((edit) => vscode.TextEdit.replace(toRange(document, edit), edit.newText)),
    );
    return vscode.workspace.applyEdit(change);
}

function toRange(document: vscode.TextDocument, edit: TextOffsetEdit): vscode.Range {
    return new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end));
}
