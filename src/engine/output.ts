import { FormatRefusal, LayoutOptions } from './types';

const JOIN_EVERY = 8192;
const CACHED_DEPTHS = 200;
/** Just under the longest string V8 can hold. */
const MAX_TEXT_LENGTH = 2 ** 29 - 1024;

/** Collects formatted text. Call `take` regularly when streaming to keep memory flat. */
export class Output {
    private parts: string[] = [];
    private joined: string[] = [];
    private held = 0;
    private endsWithNewline = false;
    private readonly lineBreaks: string[] = [];
    public isEmpty = true;

    public constructor(private readonly options: LayoutOptions) {}

    public push(text: string): void {
        if (text.length === 0) {
            return;
        }
        this.held += text.length;
        if (this.held > MAX_TEXT_LENGTH) {
            throw new FormatRefusal('The formatted result would be too large to hold in memory', 0);
        }
        this.isEmpty = false;
        this.endsWithNewline = text.charCodeAt(text.length - 1) === 10;
        this.parts.push(text);
        if (this.parts.length >= JOIN_EVERY) {
            this.joined.push(this.parts.join(''));
            this.parts = [];
        }
    }

    public lineBreak(depth: number): void {
        const { eol, linePrefix, indentUnit } = this.options;
        if (depth >= CACHED_DEPTHS) {
            this.push(eol + linePrefix + indentUnit.repeat(depth));
            return;
        }
        this.push((this.lineBreaks[depth] ??= eol + linePrefix + indentUnit.repeat(depth)));
    }

    public finalNewline(): void {
        if (this.options.insertFinalNewline && !this.isEmpty && !this.endsWithNewline) {
            this.push(this.options.eol);
        }
    }

    public take(): string {
        this.joined.push(this.parts.join(''));
        const text = this.joined.join('');
        this.parts = [];
        this.joined = [];
        this.held = 0;
        return text;
    }
}
