import { ChunkScanner } from '../chunkScanner';
import { Output } from '../output';
import { FormatRefusal, LayoutOptions, isWhitespace } from '../types';

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const LITERALS = new Set(['true', 'false', 'null']);

interface Container {
    readonly isObject: boolean;
    readonly offset: number;
    isEmpty: boolean;
}

type Expectation = 'value' | 'valueOrClose' | 'keyOrClose' | 'colon' | 'commaOrClose' | 'nothing';

/**
 * Re-indents JSON without converting any value: strings, numbers and comments are copied
 * exactly as written. Comments and trailing commas are accepted. Anything else outside the
 * JSON grammar is refused, never skipped.
 */
export class JsonFormatter extends ChunkScanner {
    private readonly stack: Container[] = [];
    private expected: Expectation = 'value';
    /** Layout the next value wants before it. */
    private gap: 'none' | 'space' | 'line' = 'none';
    private sawLineBreak = false;
    private afterComment: 'none' | 'line' | 'block' = 'none';
    /** Number of keys, values and comments copied. */
    public itemCount = 0;

    public constructor(
        private readonly out: Output,
        private readonly options: LayoutOptions,
    ) {
        super();
    }

    protected scan(buffer: string, isLast: boolean): number {
        let i = 0;
        for (;;) {
            while (i < buffer.length) {
                const code = buffer.charCodeAt(i);
                if (!isWhitespace(code)) {
                    break;
                }
                if (code === 10 || code === 13) {
                    this.sawLineBreak = true;
                }
                i += 1;
            }
            if (i >= buffer.length) {
                return i;
            }
            const end = this.readToken(buffer, i, isLast);
            if (end === -1) {
                return i;
            }
            this.sawLineBreak = false;
            i = end;
        }
    }

    protected finish(): void {
        const open = this.stack[this.stack.length - 1];
        if (open !== undefined) {
            throw new FormatRefusal(
                `This ${open.isObject ? '{' : '['} is never closed`,
                open.offset,
            );
        }
        if (this.expected === 'value') {
            throw new FormatRefusal('The document contains no value', 0);
        }
        this.out.finalNewline();
    }

    /** Handles one token and returns its end, or -1 when more text is needed. */
    private readToken(buffer: string, start: number, isLast: boolean): number {
        const ch = buffer[start];
        switch (ch) {
            case '{':
            case '[':
                this.expectValue(start, `Unexpected "${ch}"`);
                this.beforeValue();
                this.out.push(ch);
                this.stack.push({
                    isObject: ch === '{',
                    offset: this.base + start,
                    isEmpty: true,
                });
                this.expected = ch === '{' ? 'keyOrClose' : 'valueOrClose';
                this.gap = 'line';
                return start + 1;
            case '}':
            case ']':
                this.close(ch, start);
                return start + 1;
            case ',':
                if (this.expected !== 'commaOrClose') {
                    this.refuse('Unexpected ","', start);
                }
                this.beforePunctuation();
                this.out.push(',');
                this.expected = this.current()?.isObject ? 'keyOrClose' : 'valueOrClose';
                this.gap = 'line';
                return start + 1;
            case ':':
                if (this.expected !== 'colon') {
                    this.refuse('Unexpected ":"', start);
                }
                this.beforePunctuation();
                this.out.push(':');
                this.expected = 'value';
                this.gap = 'space';
                return start + 1;
            case '/':
                return this.readComment(buffer, start, isLast);
            case '"': {
                const end = this.stringEnd(buffer, start, isLast);
                if (end !== -1) {
                    this.scalar(buffer.slice(start, end), start, true);
                }
                return end;
            }
            default: {
                const end = wordEnd(buffer, start);
                if (end === buffer.length && !isLast) {
                    return -1;
                }
                const word = buffer.slice(start, end);
                if (!LITERALS.has(word) && !NUMBER.test(word)) {
                    this.refuse(`Not valid JSON: ${preview(word)}`, start);
                }
                this.scalar(word, start, false);
                return end;
            }
        }
    }

    private scalar(raw: string, start: number, isString: boolean): void {
        if (this.expected === 'keyOrClose') {
            if (!isString) {
                this.refuse(`Property names need double quotes: ${preview(raw)}`, start);
            }
            this.beforeValue();
            this.expected = 'colon';
        } else {
            this.expectValue(start, `Unexpected ${preview(raw)}`);
            this.beforeValue();
            this.afterValue();
        }
        this.out.push(raw);
        this.itemCount += 1;
    }

    private close(ch: string, start: number): void {
        const container = this.current();
        const isObject = ch === '}';
        const mayClose =
            this.expected === 'commaOrClose' ||
            this.expected === (isObject ? 'keyOrClose' : 'valueOrClose');
        if (container === undefined || container.isObject !== isObject || !mayClose) {
            this.refuse(`Unexpected "${ch}"`, start);
        }
        this.stack.pop();
        if (this.afterComment === 'line' || (!container.isEmpty && !this.options.minify)) {
            this.out.lineBreak(this.options.minify ? 0 : this.stack.length);
        }
        this.afterComment = 'none';
        this.out.push(ch);
        this.afterValue();
    }

    private readComment(buffer: string, start: number, isLast: boolean): number {
        if (start + 1 >= buffer.length && !isLast) {
            return -1;
        }
        const kind = buffer[start + 1];
        let end: number;
        if (kind === '/') {
            end = start + 2;
            while (end < buffer.length && buffer[end] !== '\n' && buffer[end] !== '\r') {
                end += 1;
            }
            if (end === buffer.length && !isLast) {
                return -1;
            }
        } else if (kind === '*') {
            const close = buffer.indexOf('*/', start + 2);
            if (close === -1) {
                if (!isLast) {
                    return -1;
                }
                this.refuse('This comment is never closed', start);
            }
            end = close + 2;
        } else {
            this.refuse('Unexpected "/"', start);
        }

        if (this.afterComment === 'line' || (this.sawLineBreak && !this.options.minify)) {
            if (!this.out.isEmpty) {
                this.lineBreak();
            }
        } else if (!this.out.isEmpty && !this.options.minify) {
            this.out.push(' ');
        }
        const container = this.current();
        if (container !== undefined) {
            container.isEmpty = false;
        }
        this.out.push(buffer.slice(start, end));
        this.afterComment = kind === '/' ? 'line' : 'block';
        this.itemCount += 1;
        return end;
    }

    private stringEnd(buffer: string, start: number, isLast: boolean): number {
        for (let i = start + 1; i < buffer.length; i++) {
            const code = buffer.charCodeAt(i);
            if (code === 34) {
                return i + 1;
            }
            if (code === 92) {
                i += 1;
            } else if (code === 10 || code === 13) {
                this.refuse('This string is never closed', start);
            }
        }
        if (isLast) {
            this.refuse('This string is never closed', start);
        }
        return -1;
    }

    private expectValue(start: number, message: string): void {
        if (this.expected === 'nothing') {
            this.refuse('Only one top-level value is supported (is this JSON Lines?)', start);
        }
        if (this.expected !== 'value' && this.expected !== 'valueOrClose') {
            this.refuse(message, start);
        }
    }

    private beforeValue(): void {
        const container = this.current();
        if (container !== undefined) {
            container.isEmpty = false;
        }
        if (this.afterComment === 'line') {
            this.lineBreak();
        } else if (!this.options.minify) {
            if (this.gap === 'line' || (this.afterComment === 'block' && this.wantsOwnLine())) {
                this.lineBreak();
            } else if (this.gap === 'space' || this.afterComment === 'block') {
                this.out.push(' ');
            }
        }
        this.afterComment = 'none';
    }

    /** Keeps a header comment above the document on its own line. */
    private wantsOwnLine(): boolean {
        return this.gap === 'none' && this.sawLineBreak;
    }

    private beforePunctuation(): void {
        if (this.afterComment === 'line') {
            this.lineBreak();
        }
        this.afterComment = 'none';
    }

    private afterValue(): void {
        this.expected = this.stack.length === 0 ? 'nothing' : 'commaOrClose';
        this.gap = 'none';
    }

    private lineBreak(): void {
        this.out.lineBreak(this.options.minify ? 0 : this.stack.length);
    }

    private current(): Container | undefined {
        return this.stack[this.stack.length - 1];
    }

    private refuse(message: string, start: number): never {
        throw new FormatRefusal(message, this.base + start);
    }
}

function wordEnd(buffer: string, start: number): number {
    let i = start;
    while (i < buffer.length) {
        const code = buffer.charCodeAt(i);
        // Stop at whitespace and at " , / : [ ] { }
        if (
            isWhitespace(code) ||
            code === 34 ||
            code === 44 ||
            code === 47 ||
            code === 58 ||
            code === 91 ||
            code === 93 ||
            code === 123 ||
            code === 125
        ) {
            break;
        }
        i += 1;
    }
    return i;
}

function preview(text: string): string {
    return text.length > 24 ? `${text.slice(0, 24)}…` : text;
}
