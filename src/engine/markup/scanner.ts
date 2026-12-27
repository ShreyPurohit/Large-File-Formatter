import { ChunkScanner } from '../chunkScanner';
import { FormatRefusal } from '../types';
import { FOREIGN_ROOTS, RAW_TEXT_ELEMENTS, VOID_ELEMENTS } from './html';

export type MarkupDialect = 'xml' | 'html';

/** `misc` covers comments, doctypes and processing instructions. */
export type MarkupTokenKind = 'text' | 'cdata' | 'misc' | 'open' | 'close' | 'empty';

export interface MarkupSink {
    token(kind: MarkupTokenKind, raw: string, name: string, offset: number): void;
    end(): void;
}

/** Longest fixed prefix that decides what a token is: `<![CDATA[` and `<!DOCTYPE`. */
const LOOKAHEAD = 9;
const XML_NAME_START = /[A-Za-z_:\u0080-\uffff]/;
const HTML_NAME_START = /[A-Za-z]/;

/** Splits XML or HTML into tokens that together cover every character of the input. */
export class MarkupScanner extends ChunkScanner {
    /** Set while inside an element such as `<script>`, whose content is not markup. */
    private rawTextElement: { readonly name: string; readonly offset: number } | null = null;
    /** How many `<svg>` and `<math>` elements are open. */
    private foreignDepth = 0;

    public constructor(
        private readonly dialect: MarkupDialect,
        private readonly sink: MarkupSink,
    ) {
        super();
    }

    protected scan(buffer: string, isLast: boolean): number {
        let i = 0;
        while (i < buffer.length) {
            const end =
                this.rawTextElement !== null
                    ? this.readRawText(buffer, i, isLast, this.rawTextElement)
                    : this.readToken(buffer, i, isLast);
            if (end === -1) {
                return i;
            }
            i = end;
        }
        return i;
    }

    protected finish(): void {
        if (this.rawTextElement !== null) {
            throw new FormatRefusal(
                `<${this.rawTextElement.name}> is never closed`,
                this.rawTextElement.offset,
            );
        }
        this.sink.end();
    }

    private readToken(buffer: string, start: number, isLast: boolean): number {
        if (buffer[start] !== '<') {
            return this.readText(buffer, start, start, isLast);
        }
        if (!isLast && buffer.length - start < LOOKAHEAD) {
            return -1;
        }
        const next = buffer[start + 1] ?? '';
        if (next === '!') {
            return this.readDeclaration(buffer, start, isLast);
        }
        if (next === '?') {
            const isXml = this.dialect === 'xml';
            return this.readUntil(buffer, start, start + 2, isXml ? '?>' : '>', 'misc', isLast);
        }
        const nameAt = next === '/' ? start + 2 : start + 1;
        const nameStart = this.dialect === 'xml' ? XML_NAME_START : HTML_NAME_START;
        if (!nameStart.test(buffer[nameAt] ?? '')) {
            if (this.dialect === 'xml') {
                this.refuse('Unexpected "<"; write it as &lt; in text', start);
            }
            return next === '/'
                ? this.readUntil(buffer, start, nameAt, '>', 'misc', isLast)
                : this.readText(buffer, start, start + 1, isLast);
        }
        return this.readTag(buffer, start, nameAt, isLast);
    }

    private readText(buffer: string, start: number, from: number, isLast: boolean): number {
        let end = buffer.indexOf('<', from);
        // In HTML, a `<` that cannot start a tag is ordinary text.
        while (this.dialect === 'html' && end !== -1 && end + 1 < buffer.length) {
            if (/[A-Za-z/!?]/.test(buffer[end + 1])) {
                break;
            }
            end = buffer.indexOf('<', end + 1);
        }
        if (this.dialect === 'html' && end === buffer.length - 1 && isLast) {
            end = -1;
        }
        if (end === -1) {
            if (!isLast) {
                return -1;
            }
            end = buffer.length;
        }
        this.emit('text', buffer, start, end, '');
        return end;
    }

    private readDeclaration(buffer: string, start: number, isLast: boolean): number {
        if (buffer.startsWith('<!--', start)) {
            // HTML also ends a comment at `<!-->`, where the dashes overlap.
            const from = this.dialect === 'html' ? start + 2 : start + 4;
            return this.readUntil(buffer, start, from, '-->', 'misc', isLast);
        }
        if (this.dialect === 'html') {
            return this.readUntil(buffer, start, start + 2, '>', 'misc', isLast);
        }
        if (buffer.startsWith('<![CDATA[', start)) {
            return this.readUntil(buffer, start, start + 9, ']]>', 'cdata', isLast);
        }
        if (buffer.slice(start, start + 9).toUpperCase() !== '<!DOCTYPE') {
            this.refuse('Unexpected "<!"', start);
        }
        return this.readDoctype(buffer, start, isLast);
    }

    private readDoctype(buffer: string, start: number, isLast: boolean): number {
        let depth = 0;
        let i = start + '<!DOCTYPE'.length;
        while (i < buffer.length) {
            const ch = buffer[i];
            let skipTo = i;
            if (ch === '"' || ch === "'") {
                skipTo = buffer.indexOf(ch, i + 1);
            } else if (buffer.startsWith('<!--', i)) {
                skipTo = buffer.indexOf('-->', i + 4);
            } else if (buffer.startsWith('<?', i)) {
                skipTo = buffer.indexOf('?>', i + 2);
            } else if (ch === '[') {
                depth += 1;
            } else if (ch === ']') {
                depth -= 1;
            } else if (ch === '>' && depth <= 0) {
                this.emit('misc', buffer, start, i + 1, '');
                return i + 1;
            }
            if (skipTo === -1) {
                break;
            }
            i = skipTo + 1;
        }
        return this.incomplete('The DOCTYPE is never closed', start, isLast);
    }

    private readTag(buffer: string, start: number, nameAt: number, isLast: boolean): number {
        let quote = 0;
        let previous = 0;
        for (let i = nameAt; i < buffer.length; i++) {
            const code = buffer.charCodeAt(i);
            if (quote !== 0) {
                if (code === quote) {
                    quote = 0;
                    previous = code;
                }
                continue;
            }
            // Quotes only delimit a value straight after `=`, as in <p title=it's>.
            if ((code === 34 || code === 39) && previous === 61) {
                quote = code;
            } else if (code === 62) {
                this.emitTag(buffer, start, nameAt, i + 1);
                return i + 1;
            } else if (code === 60 && this.dialect === 'xml') {
                this.refuse('This tag is never closed', start);
            }
            if (code > 32) {
                previous = code;
            }
        }
        return this.incomplete('This tag is never closed', start, isLast);
    }

    private emitTag(buffer: string, start: number, nameAt: number, end: number): void {
        let nameEnd = nameAt;
        while (!/[\s/>]/.test(buffer[nameEnd])) {
            nameEnd += 1;
        }
        const written = buffer.slice(nameAt, nameEnd);
        const name = this.dialect === 'html' ? written.toLowerCase() : written;
        const kind =
            nameAt === start + 2
                ? 'close'
                : buffer[end - 2] === '/' && this.slashCloses(name)
                  ? 'empty'
                  : 'open';
        if (this.dialect === 'html' && FOREIGN_ROOTS.has(name) && kind !== 'empty') {
            this.foreignDepth = Math.max(0, this.foreignDepth + (kind === 'open' ? 1 : -1));
        }
        if (kind === 'open' && this.dialect === 'html' && RAW_TEXT_ELEMENTS.has(name)) {
            this.rawTextElement = { name, offset: this.base + start };
        }
        this.emit(kind, buffer, start, end, name);
    }

    /** Browsers ignore the slash in HTML tags such as `<pre/>`, which stay open. */
    private slashCloses(name: string): boolean {
        return (
            this.dialect === 'xml' ||
            this.foreignDepth > 0 ||
            VOID_ELEMENTS.has(name) ||
            FOREIGN_ROOTS.has(name)
        );
    }

    private readRawText(
        buffer: string,
        start: number,
        isLast: boolean,
        element: { readonly name: string; readonly offset: number },
    ): number {
        const close = new RegExp(`</${element.name}(?=[\\s/>])`, 'gi');
        close.lastIndex = start;
        const match = close.exec(buffer);
        if (match === null) {
            if (!isLast) {
                return -1;
            }
            throw new FormatRefusal(`<${element.name}> is never closed`, element.offset);
        }
        this.rawTextElement = null;
        if (match.index > start) {
            this.emit('text', buffer, start, match.index, '');
        }
        return match.index;
    }

    private readUntil(
        buffer: string,
        start: number,
        from: number,
        terminator: string,
        kind: MarkupTokenKind,
        isLast: boolean,
    ): number {
        const at = buffer.indexOf(terminator, from);
        if (at === -1) {
            return this.incomplete(`"${terminator}" is missing`, start, isLast);
        }
        const end = at + terminator.length;
        this.emit(kind, buffer, start, end, '');
        return end;
    }

    private incomplete(message: string, start: number, isLast: boolean): -1 {
        if (isLast) {
            this.refuse(message, start);
        }
        return -1;
    }

    private emit(
        kind: MarkupTokenKind,
        buffer: string,
        start: number,
        end: number,
        name: string,
    ): void {
        this.sink.token(kind, buffer.slice(start, end), name, this.base + start);
    }

    private refuse(message: string, start: number): never {
        throw new FormatRefusal(message, this.base + start);
    }
}
