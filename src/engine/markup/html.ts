/** Elements with no content and no closing tag. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set(
    'area base br col embed hr img input link meta param source track wbr'.split(' '),
);

/** Elements whose content follows XML rules, where `<path/>` is a complete element. */
export const FOREIGN_ROOTS: ReadonlySet<string> = new Set(['svg', 'math']);

/** Elements whose content is text, not markup, up to the matching closing tag. */
export const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set(
    'script style textarea title xmp iframe noembed noframes noscript'.split(' '),
);

/** Elements that show their whitespace as written. */
export const PRESERVED_ELEMENTS: ReadonlySet<string> = new Set(['pre', 'listing', 'textarea']);

/**
 * Elements that whitespace can be placed around without a visible change, because they are
 * blocks, table parts or not displayed. Everything else is treated as inline.
 */
export const BLOCK_ELEMENTS: ReadonlySet<string> = new Set(
    (
        'address article aside blockquote body caption center col colgroup dd details dialog dir ' +
        'div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head ' +
        'header hgroup hr html legend li main menu nav noframes ol optgroup option p pre search ' +
        'section summary table tbody td tfoot th thead tr ul listing xmp ' +
        'area base link meta param script source style template title track'
    ).split(' '),
);

/**
 * Elements whose own content can be laid out. An inline element such as `<span>` never
 * qualifies: whitespace inside it shows up in the surrounding line even if it holds only a
 * `<script>`. The extra names are inline boxes that do not display whitespace inside them.
 */
export const CONTAINER_ELEMENTS: ReadonlySet<string> = new Set([
    ...BLOCK_ELEMENTS,
    'select',
    'datalist',
    'audio',
    'video',
]);

const CLOSES_PARAGRAPH = new Set(
    (
        'address article aside blockquote center details dialog dir div dl fieldset figcaption ' +
        'figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre search ' +
        'section table ul dd dt'
    ).split(' '),
);

interface ImpliedEnd {
    /** Open elements that the new tag ends. */
    readonly ends: ReadonlySet<string>;
    /** Elements the search does not look beyond. */
    readonly within: ReadonlySet<string>;
}

const rule = (ends: string, within: string): ImpliedEnd => ({
    ends: new Set(ends.split(' ')),
    within: new Set(within.split(' ')),
});

/** HTML lets authors leave out closing tags such as `</li>`; the next tag then implies them. */
const IMPLIED_ENDS: ReadonlyMap<string, ImpliedEnd> = new Map([
    ['li', rule('li', 'ul ol menu dir')],
    ['dt', rule('dt dd', 'dl')],
    ['dd', rule('dt dd', 'dl')],
    ['option', rule('option', 'select optgroup datalist')],
    ['optgroup', rule('option optgroup', 'select')],
    ['td', rule('td th', 'tr table')],
    ['th', rule('td th', 'tr table')],
    ['tr', rule('tr', 'table thead tbody tfoot')],
    ['tbody', rule('thead tbody tfoot caption colgroup', 'table')],
    ['tfoot', rule('thead tbody caption colgroup', 'table')],
    ['thead', rule('caption colgroup', 'table')],
    ['body', rule('head', 'html')],
    ['rt', rule('rt rp', 'ruby')],
    ['rp', rule('rt rp', 'ruby')],
]);

const PARAGRAPH = rule('p', 'button table td th caption object template');

/** Returns how many of the open elements a new `<name>` tag ends, counted from the innermost. */
export function countImpliedEnds(openNames: readonly { readonly name: string }[], name: string) {
    const count = countEnded(openNames, IMPLIED_ENDS.get(name));
    return count > 0 || !CLOSES_PARAGRAPH.has(name) ? count : countEnded(openNames, PARAGRAPH);
}

function countEnded(
    openNames: readonly { readonly name: string }[],
    implied: ImpliedEnd | undefined,
): number {
    if (implied === undefined) {
        return 0;
    }
    for (let i = openNames.length - 1; i > 0; i--) {
        if (implied.ends.has(openNames[i].name)) {
            return openNames.length - i;
        }
        if (implied.within.has(openNames[i].name)) {
            return 0;
        }
    }
    return 0;
}
