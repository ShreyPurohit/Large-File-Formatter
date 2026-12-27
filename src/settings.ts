import * as vscode from 'vscode';
import { FormatLanguage } from './engine/types';

const SECTION = 'large-file-formatter';
const DEFAULT_WORKER_THRESHOLD = 128 * 1024;

/** Replaced by `workerThresholdBytes` in 0.3.0; still honoured when set. */
const LEGACY_THRESHOLDS: Partial<Record<FormatLanguage, string>> = {
    json: 'jsonWorkerThresholdBytes',
    html: 'htmlWorkerThresholdBytes',
};

export interface Settings {
    readonly insertFinalNewline: boolean;
    readonly workerThresholdBytes: number;
    readonly showFormatTiming: boolean;
}

export function readSettings(scope: vscode.ConfigurationScope, language: FormatLanguage): Settings {
    const config = vscode.workspace.getConfiguration(SECTION, scope);
    const legacyKey = LEGACY_THRESHOLDS[language];
    const legacy = legacyKey === undefined ? undefined : explicitNumber(config, legacyKey);
    const threshold =
        legacy ?? config.get<number>('workerThresholdBytes', DEFAULT_WORKER_THRESHOLD);
    return {
        insertFinalNewline: config.get<boolean>('insertFinalNewline', true),
        workerThresholdBytes: Math.max(1024, threshold),
        showFormatTiming: config.get<boolean>('showFormatTiming', false),
    };
}

function explicitNumber(config: vscode.WorkspaceConfiguration, key: string): number | undefined {
    const found = config.inspect<number>(key);
    return found?.workspaceFolderValue ?? found?.workspaceValue ?? found?.globalValue;
}
