import * as fs from 'node:fs';
import { createFingerprint } from '../engine/fingerprint';
import { prepareFormatting } from '../engine/format';
import { Output } from '../engine/output';
import { FormatRefusal, LayoutOptions } from '../engine/types';
import { FileOutcome, FileRequest } from './protocol';

const CHUNK_BYTES = 4 * 1024 * 1024;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/**
 * Formats a file of any size into a new file. The input is only ever read.
 *
 * Bytes are treated as Latin-1 characters. JSON and XML syntax is ASCII, so UTF-8 and other
 * ASCII-based encodings pass through byte for byte, including any invalid sequences.
 */
export function formatFile(
    request: FileRequest,
    onProgress: (fraction: number) => void,
): FileOutcome {
    const input = fs.openSync(request.input, 'r');
    let output: number | null = null;
    let finished = false;
    try {
        const before = fs.fstatSync(input);
        const head = Buffer.alloc(64 * 1024);
        const headLength = fs.readSync(input, head, 0, head.length, 0);
        const bomLength = head.subarray(0, 3).equals(UTF8_BOM) ? 3 : 0;
        const start = head.toString('latin1', bomLength, headLength);
        if (/^(?:\xff\xfe|\xfe\xff)/.test(start) || start.slice(0, 4).includes('\0')) {
            return refused('UTF-16 and UTF-32 files are not supported; save it as UTF-8 first');
        }
        const language = /^[ \t\r\n]*</.test(start) ? 'xml' : 'json';
        const options: LayoutOptions = {
            ...request.options,
            eol: start.includes('\r\n') ? '\r\n' : '\n',
            linePrefix: '',
        };

        const passes = language === 'xml' ? 2 : 1;
        let pass = 0;
        const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
        const readAll = (receive: (chunk: string) => void): void => {
            let position = bomLength;
            for (;;) {
                const length = fs.readSync(input, buffer, 0, buffer.length, position);
                if (length === 0) {
                    break;
                }
                receive(buffer.toString('latin1', 0, length));
                position += length;
                onProgress(Math.min(1, (pass + position / Math.max(1, before.size)) / passes));
            }
            pass += 1;
        };

        try {
            const out = new Output(options);
            const formatting = prepareFormatting(language, options, out, (receiver) => {
                readAll((chunk) => receiver.write(chunk));
                receiver.end();
            });
            const target = fs.openSync(request.temporary, 'wx');
            output = target;
            let bytesWritten = 0;
            const read = createFingerprint(language);
            const written = createFingerprint(language);
            const flush = (): void => {
                const text = out.take();
                written.write(text);
                bytesWritten += writeFully(target, Buffer.from(text, 'latin1'));
            };
            if (bomLength > 0) {
                bytesWritten += writeFully(target, UTF8_BOM);
            }
            readAll((chunk) => {
                read.write(chunk);
                formatting.write(chunk);
                flush();
            });
            formatting.end();
            flush();

            const after = fs.fstatSync(input);
            if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
                return refused('The file changed while it was being read; try again');
            }
            if (read.digest() !== written.digest() || fs.fstatSync(target).size !== bytesWritten) {
                return refused('The result did not match the original content');
            }
            fs.fsyncSync(target);
            fs.closeSync(target);
            output = null;
            fs.renameSync(request.temporary, request.output);
            finished = true;
            return { ok: true, language, itemCount: formatting.itemCount, bytesWritten };
        } catch (error: unknown) {
            if (error instanceof FormatRefusal) {
                return refused(
                    decode(error.message),
                    lineAt(input, error.offset + bomLength, buffer),
                );
            }
            throw error;
        }
    } finally {
        fs.closeSync(input);
        if (output !== null) {
            fs.closeSync(output);
        }
        if (!finished) {
            fs.rmSync(request.temporary, { force: true });
        }
    }
}

function refused(reason: string, line: number | null = null): FileOutcome {
    return { ok: false, reason, line };
}

function writeFully(file: number, data: Buffer): number {
    let done = 0;
    while (done < data.length) {
        done += fs.writeSync(file, data, done);
    }
    return data.length;
}

function lineAt(file: number, offset: number, buffer: Buffer): number {
    let line = 1;
    let position = 0;
    while (position < offset) {
        const wanted = Math.min(buffer.length, offset - position);
        const length = fs.readSync(file, buffer, 0, wanted, position);
        if (length === 0) {
            break;
        }
        for (let i = 0; i < length; i++) {
            if (buffer[i] === 10) {
                line += 1;
            }
        }
        position += length;
    }
    return line;
}

/** Turns Latin-1 characters quoted from the file back into readable UTF-8. */
function decode(message: string): string {
    return message.replace(/[\x80-\xff]+/g, (bytes) =>
        Buffer.from(bytes, 'latin1').toString('utf8'),
    );
}
