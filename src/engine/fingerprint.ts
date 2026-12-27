import { FormatLanguage, isWhitespace } from './types';

const QUOTE = 34;
const SLASH = 47;
const STAR = 42;
const BACKSLASH = 92;
const LESS_THAN = 60;
const GREATER_THAN = 62;
const EXCLAMATION = 33;
const QUESTION = 63;
const DASH = 45;

/**
 * Summarises everything in a document that formatting must not change. Comparing the summary
 * of the input with that of the output is the final safety check. It works on characters and
 * shares no code with the scanners, so a scanner bug cannot hide itself.
 */
export abstract class Fingerprint {
    private a = 0x811c9dc5 | 0;
    private b = 0x9747b28c | 0;
    private count = 0;

    public abstract write(text: string): void;

    public digest(): string {
        return `${this.count}:${this.a >>> 0}:${this.b >>> 0}`;
    }

    protected add(code: number): void {
        this.a = Math.imul(this.a ^ code, 0x01000193);
        this.b = Math.imul(this.b ^ (this.b >>> 15) ^ code, 0x5bd1e995);
        this.count += 1;
    }

    protected save(): readonly [number, number, number] {
        return [this.a, this.b, this.count];
    }

    protected restore(state: readonly [number, number, number]): void {
        [this.a, this.b, this.count] = state;
    }
}

/** Counts every character except whitespace outside strings and comments. */
class JsonFingerprint extends Fingerprint {
    private mode: 'code' | 'string' | 'escape' | 'slash' | 'line' | 'block' | 'blockStar' = 'code';

    public write(text: string): void {
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            switch (this.mode) {
                case 'string':
                    this.mode = code === QUOTE ? 'code' : code === BACKSLASH ? 'escape' : 'string';
                    break;
                case 'escape':
                    this.mode = 'string';
                    break;
                case 'line':
                    if (code === 10 || code === 13) {
                        this.mode = 'code';
                        continue;
                    }
                    break;
                case 'block':
                case 'blockStar':
                    this.mode =
                        code === STAR
                            ? 'blockStar'
                            : code === SLASH && this.mode === 'blockStar'
                              ? 'code'
                              : 'block';
                    break;
                default:
                    if (isWhitespace(code)) {
                        this.mode = 'code';
                        continue;
                    }
                    if (this.mode === 'slash' && code === SLASH) {
                        this.mode = 'line';
                    } else if (this.mode === 'slash' && code === STAR) {
                        this.mode = 'block';
                    } else {
                        this.mode = code === QUOTE ? 'string' : code === SLASH ? 'slash' : 'code';
                    }
            }
            this.add(code);
        }
    }
}

/**
 * Counts every character except whitespace that fills the whole gap between two tags, or that
 * starts or ends the document. In XML, `<a> </a>` is counted because that space is the value.
 */
class MarkupFingerprint extends Fingerprint {
    private previous = 0;
    /** First character after the latest `<`: tells opening tags from `</`, `<!` and `<?`. */
    private tagStart = 0;
    private afterOpenTag = false;
    /** State before the current run of whitespace. */
    private beforeRun = this.save();
    private runFollowsTag = true;
    private inRun = false;
    /** A gap after an opening tag, waiting for the next character to tell what follows it. */
    private undecidedGap = false;

    public constructor(private readonly countLeafWhitespace: boolean) {
        super();
    }

    public write(text: string): void {
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (this.previous === LESS_THAN) {
                this.tagStart = code;
                if (this.undecidedGap && code !== SLASH) {
                    this.restore(this.beforeRun);
                    this.add(LESS_THAN);
                }
                this.undecidedGap = false;
            }
            if (isWhitespace(code)) {
                if (!this.inRun) {
                    this.beforeRun = this.save();
                    this.runFollowsTag = this.previous === GREATER_THAN || this.previous === 0;
                    this.inRun = true;
                }
            } else {
                if (code === LESS_THAN && this.inRun && this.runFollowsTag) {
                    if (this.countLeafWhitespace && this.afterOpenTag) {
                        this.undecidedGap = true;
                    } else {
                        this.restore(this.beforeRun);
                    }
                } else if (code === GREATER_THAN) {
                    // `->` and `?>` end comments and instructions, which may contain `<`.
                    this.afterOpenTag =
                        this.previous !== SLASH &&
                        this.previous !== DASH &&
                        this.previous !== QUESTION &&
                        this.tagStart !== SLASH &&
                        this.tagStart !== EXCLAMATION &&
                        this.tagStart !== QUESTION;
                }
                this.inRun = false;
            }
            this.add(code);
            this.previous = code;
        }
    }

    public override digest(): string {
        if (this.inRun) {
            this.restore(this.beforeRun);
        }
        return super.digest();
    }
}

export function createFingerprint(language: FormatLanguage): Fingerprint {
    return language === 'json' || language === 'jsonc'
        ? new JsonFingerprint()
        : new MarkupFingerprint(language === 'xml');
}
