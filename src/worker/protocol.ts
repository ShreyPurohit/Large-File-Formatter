import { EditOutcome, TextRange } from '../engine/formatEdits';
import { FormatLanguage, LayoutOptions } from '../engine/types';

export interface TextRequest {
    readonly kind: 'text';
    readonly language: FormatLanguage;
    readonly text: string;
    readonly options: LayoutOptions;
    readonly range?: TextRange;
}

export interface FileRequest {
    readonly kind: 'file';
    readonly input: string;
    readonly output: string;
    /** Written first and renamed to `output` only when complete and checked. */
    readonly temporary: string;
    readonly options: Omit<LayoutOptions, 'eol' | 'linePrefix'>;
}

export type FileOutcome =
    | {
          readonly ok: true;
          readonly language: 'json' | 'xml';
          readonly itemCount: number;
          readonly bytesWritten: number;
      }
    | { readonly ok: false; readonly reason: string; readonly line: number | null };

export interface Outcomes {
    text: EditOutcome;
    file: FileOutcome;
}

export type WorkerRequest = TextRequest | FileRequest;

export type WorkerMessage =
    | { readonly kind: 'progress'; readonly fraction: number }
    | { readonly kind: 'done'; readonly outcome: EditOutcome | FileOutcome }
    | { readonly kind: 'failed'; readonly message: string };
