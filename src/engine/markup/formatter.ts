import { Output } from '../output';
import { FormatRefusal, LayoutOptions, isBlank } from '../types';
import {
    BLOCK_ELEMENTS,
    CONTAINER_ELEMENTS,
    PRESERVED_ELEMENTS,
    VOID_ELEMENTS,
    countImpliedEnds,
} from './html';
import { MarkupDialect, MarkupSink, MarkupTokenKind } from './scanner';

const XML_SPACE = /\sxml:space\s*=\s*["'](preserve|default)["']/;
const PRESERVING_STYLE = /white-space(?:-collapse)?\s*:\s*(?:pre|break-spaces|preserve)/i;

/** One bit per element, so the plan for a file with 100 million elements fits in 12 MB. */
export class LayoutPlan {
    private bits = new Uint8Array(1024);

    public allow(element: number): void {
        const byte = element >>> 3;
        if (byte >= this.bits.length) {
            const larger = new Uint8Array(Math.max(byte + 1, this.bits.length * 2));
            larger.set(this.bits);
            this.bits = larger;
        }
        this.bits[byte] |= 1 << (element & 7);
    }

    /** Whether whitespace directly inside this element may change. */
    public allows(element: number): boolean {
        return ((this.bits[element >>> 3] ?? 0) & (1 << (element & 7))) !== 0;
    }
}

interface OpenElement {
    /** Position among all elements in the document; 0 is the document itself. */
    readonly index: number;
    readonly name: string;
    readonly offset: number;
}

/** Tracks which elements are open, including HTML elements that are closed by implication. */
abstract class TreeWalker<Element extends OpenElement> implements MarkupSink {
    protected readonly open: Element[] = [];
    private elementCount = 0;

    protected constructor(protected readonly dialect: MarkupDialect) {
        this.open.push(this.createElement(0, '', 0, ''));
    }

    public token(kind: MarkupTokenKind, raw: string, name: string, offset: number): void {
        switch (kind) {
            case 'open':
                if (this.dialect === 'html') {
                    this.implyEnds(countImpliedEnds(this.open, name));
                    if (VOID_ELEMENTS.has(name)) {
                        this.leaf('empty', raw, name);
                        return;
                    }
                }
                this.beforeOpen(raw, name);
                this.elementCount += 1;
                this.open.push(this.createElement(this.elementCount, name, offset, raw));
                return;
            case 'empty':
                if (this.dialect === 'html') {
                    this.implyEnds(countImpliedEnds(this.open, name));
                }
                this.leaf('empty', raw, name);
                return;
            case 'close':
                this.close(raw, name, offset);
                return;
            case 'text':
            case 'cdata':
            case 'misc':
                this.leaf(kind, raw, name);
        }
    }

    public end(): void {
        if (this.dialect === 'xml' && this.open.length > 1) {
            const { name, offset } = this.current();
            throw new FormatRefusal(`<${name}> is never closed`, offset);
        }
        this.implyEnds(this.open.length - 1);
        this.documentEnd();
    }

    protected current(): Element {
        return this.open[this.open.length - 1];
    }

    protected abstract createElement(
        index: number,
        name: string,
        offset: number,
        raw: string,
    ): Element;
    protected abstract beforeOpen(raw: string, name: string): void;
    protected abstract leaf(
        kind: Exclude<MarkupTokenKind, 'open' | 'close'> | 'strayClose',
        raw: string,
        name: string,
    ): void;
    /** Called while the element is still open. `raw` is null when its closing tag is implied. */
    protected abstract beforeClose(raw: string | null): void;
    protected abstract documentEnd(): void;

    private implyEnds(count: number): void {
        for (let i = 0; i < count; i++) {
            this.beforeClose(null);
            this.open.pop();
        }
    }

    private close(raw: string, name: string, offset: number): void {
        if (this.dialect === 'xml') {
            const element = this.current();
            if (this.open.length === 1) {
                throw new FormatRefusal(`</${name}> has no opening tag`, offset);
            }
            if (element.name !== name) {
                throw new FormatRefusal(
                    `</${name}> does not match <${element.name}>, which is still open`,
                    offset,
                );
            }
        } else {
            let match = this.open.length - 1;
            while (match > 0 && this.open[match].name !== name) {
                match -= 1;
            }
            if (match === 0) {
                this.leaf('strayClose', raw, name);
                return;
            }
            this.implyEnds(this.open.length - 1 - match);
        }
        this.beforeClose(raw);
        this.open.pop();
    }
}

interface AnalyzedElement extends OpenElement {
    readonly preserve: boolean;
    hasElements: boolean;
    /** Contains something that makes the surrounding whitespace part of the content. */
    isFixed: boolean;
}

/**
 * First pass: decides where whitespace may change. An element qualifies only when it contains
 * other elements and no text, CDATA or (in HTML) inline content of its own.
 */
export class LayoutAnalyzer extends TreeWalker<AnalyzedElement> {
    public readonly plan = new LayoutPlan();

    public constructor(dialect: MarkupDialect) {
        super(dialect);
    }

    protected createElement(
        index: number,
        name: string,
        offset: number,
        raw: string,
    ): AnalyzedElement {
        const inherited = index > 0 && this.current().preserve;
        return {
            index,
            name,
            offset,
            preserve: this.preserves(name, raw, inherited),
            hasElements: false,
            isFixed: index > 0 && this.dialect === 'html' && !CONTAINER_ELEMENTS.has(name),
        };
    }

    protected beforeOpen(_raw: string, name: string): void {
        this.addChild(name);
    }

    protected leaf(kind: string, raw: string, name: string): void {
        if (kind === 'empty') {
            this.addChild(name);
        } else if (kind === 'cdata' || kind === 'strayClose') {
            this.current().isFixed = true;
        } else if (kind === 'text' && !isBlank(raw)) {
            this.current().isFixed = true;
        }
    }

    protected beforeClose(raw: string | null): void {
        const element = this.current();
        if (raw === null) {
            // Whitespace before an implied end belongs to the element that is ending, so
            // neither it nor its parent can be laid out again without adding to that text.
            this.open[this.open.length - 2].isFixed = true;
            return;
        }
        if (element.hasElements && !element.isFixed && !element.preserve) {
            this.plan.allow(element.index);
        }
    }

    protected documentEnd(): void {
        if (!this.current().isFixed) {
            this.plan.allow(0);
        }
    }

    private addChild(name: string): void {
        const parent = this.current();
        parent.hasElements = true;
        if (this.dialect === 'html' && !BLOCK_ELEMENTS.has(name)) {
            parent.isFixed = true;
        }
    }

    private preserves(name: string, raw: string, inherited: boolean): boolean {
        if (this.dialect === 'html') {
            return inherited || PRESERVED_ELEMENTS.has(name) || PRESERVING_STYLE.test(raw);
        }
        const declared = raw.includes('xml:space') ? XML_SPACE.exec(raw) : null;
        return declared === null ? inherited : declared[1] === 'preserve';
    }
}

/** Second pass: writes the document, changing whitespace only where the plan allows it. */
export class MarkupFormatter extends TreeWalker<OpenElement> {
    /** Number of tags, comments and texts copied. */
    public itemCount = 0;

    public constructor(
        dialect: MarkupDialect,
        private readonly plan: LayoutPlan,
        private readonly out: Output,
        private readonly options: LayoutOptions,
    ) {
        super(dialect);
    }

    protected createElement(index: number, name: string, offset: number): OpenElement {
        return { index, name, offset };
    }

    protected beforeOpen(raw: string): void {
        this.write(raw, this.open.length - 1);
    }

    protected leaf(kind: string, raw: string): void {
        if (kind !== 'text') {
            this.write(raw, this.open.length - 1);
        } else if (!this.plan.allows(this.current().index)) {
            this.out.push(raw);
            this.itemCount += 1;
        }
    }

    protected beforeClose(raw: string | null): void {
        if (raw !== null) {
            this.write(raw, this.open.length - 2);
        }
    }

    protected documentEnd(): void {
        this.out.finalNewline();
    }

    private write(raw: string, depth: number): void {
        if (!this.options.minify && !this.out.isEmpty && this.plan.allows(this.current().index)) {
            this.out.lineBreak(depth);
        }
        this.out.push(raw);
        this.itemCount += 1;
    }
}
