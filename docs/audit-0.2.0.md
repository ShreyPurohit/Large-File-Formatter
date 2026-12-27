# Large File Formatter 0.2.0: engineering and product audit

Audited 27 December 2026 at commit `3137268`. No repository file was changed. Test code and builds were kept outside the repository.

**What was tested is what shipped.** A fresh production build is byte-identical (SHA-256) to both bundles in the local `large-file-formatter-0.2.0.vsix`.

Evidence labels used throughout:

- **Reproduced**: I ran it and saw the result.
- **Code**: read from the source, not executed.
- **Unverified**: plausible, but not proven here.

---

## 1. Executive summary

**The extension can silently delete user content, and its safety check cannot detect it.** Formatting `{"a": 1 // note` followed by `}` as JSON removes the comment and reports success. `[NaN]` becomes `[]`, and `[.5]` becomes `[5]`. VS Code's built-in formatter keeps the same comment.

**What is good**

- Small, readable code: about 1,850 lines of source, no runtime dependencies, a 22 KB package.
- No network calls, telemetry, temporary files or direct file writes. Edits go through VS Code, so they can be undone.
- Working on tokens rather than `JSON.parse` is the right idea. It keeps `12345678901234567890`, `1.0` and duplicate keys exactly as written.
- On the repository's own valid fixtures, output is correct and stable. The 4.6 MB JSON result matches `JSON.stringify(…, null, 2)` exactly.

**What is problematic**

- Three formats can change meaning: JSON loses text, XML gains whitespace inside values, HTML changes rendered spacing.
- "Very large files" stops at 50 MB. VS Code does not send bigger documents to extensions, and the extension never says so.
- For JSON it is not faster than what VS Code already includes. At 17.7M characters it took 3.4 s against 3.2 s for the built-in formatter.
- HTML gets disproportionately slower with size: 5 MB took 2.1 s, 20 MB took 26 s.

**Immediate attention:** the data-loss fixes (F-01 to F-04) and the README claims that are not true (F-13).

**Greatest potential:** lossless XML formatting, including files over 50 MB. I found no extension offering that. For JSON, one was published in November 2026.

---

## 2. Architecture

### How a format request runs

1. The extension activates when an XML, JSON or HTML file opens, and registers one formatter per language (`src/extension.ts:18-37`).
2. VS Code calls it with a document already held in memory. The extension never reads from or writes to disk.
3. It copies the whole text out (`:51`) and measures its size in bytes, twice (`:52`, `:130`).
4. Under 128 KB it formats inline. Otherwise it sends the text to one long-lived worker thread (`:131-147`).
5. The pipeline is: split into tokens, build the output, **split the output into tokens again**, then compare structure "signatures".
6. If signatures differ, the original text is returned unchanged.
7. The worker sends back the full formatted text **and** an edit containing nearly the same text. The extension ignores that edit and computes it again (`formatWorker.ts:18-24`, `extension.ts:60`).
8. One replacement, from the first difference to the last, goes to VS Code. For minified input that is the whole document.

There is no streaming or chunking. "Memory Mode: large-file" in the popup is only a label for "the worker was used" (`extension.ts:76`).

### Components

| Component | Responsibility | Assessment |
|---|---|---|
| `extension.ts` (248 lines) | Registration, settings, popup, worker client | Appropriate size, weak failure handling |
| `common/pipelines.ts` | Language dispatch | Clean, keep |
| `common/edits.ts` | Single prefix/suffix edit | Fine, but run twice |
| `json/`, `xml/`, `html/` | Tokenizer, formatter, validator, pipeline each | HTML largely copied from XML |
| `worker/formatWorker.ts` | Thin message handler | Good |

**Strengths:** pure formatting functions with no VS Code imports, one dispatcher, a persistent worker, and a clear intent to fall back to the original text.

**Main weakness:** the validator shares the tokenizer's blind spots. Text that the tokenizer drops is missing from both sides of the comparison, so they match.

**Unnecessary complexity:** a second full tokenization that does not protect content, diagnostics nobody sees, and three separate worker-threshold settings.

---

## 3. Findings register

### Critical

**F-01: JSON formatting silently deletes text**

| Field | Detail |
|---|---|
| Area / type | Data integrity / Confirmed bug |
| Evidence | `src/json/tokenizer.ts:63-69` skips unknown characters. `src/json/validation.ts:31-33` compares token kinds only. Reproduced, including in VS Code 1.131. |
| Problem | Anything outside strict JSON is dropped, then the damaged result passes validation. |
| Impact | Happens when this extension is the formatter that runs on a file in `json` mode containing comments, templates, conflict markers or JavaScript-style values. The popup reports success. Undo restores it if the user notices; format-on-save can write it to disk. |
| Recommendation | If the tokenizer meets anything it does not recognise, change nothing and report the line. |
| Complexity / confidence | Low / High |

| Input | Output |
|---|---|
| `{"a":1 // c` + newline + `}` | `{"a": 1}`, comment gone |
| `{"a":1 /* keep true */}` | `{"a": 1true}`, now invalid |
| `{'a':1}` or `{a:1}` | `{: 1}` |
| `[NaN]` | `[]` |
| `[.5]` | `[5]` |
| `[-Infinity]` | `[-]` |
| Git conflict markers around two objects | markers removed, both objects kept |

Adding one stray character to a small valid document altered content silently in **185 of 290 cases**. Files VS Code opens as `jsonc` are not affected, because the extension does not register for them. That covers `settings.json`, `launch.json`, `.babelrc` and `.eslintrc.json`, but not ordinary `.json` files with comments.

### High

**F-02: XML formatting changes data values**

| Field | Detail |
|---|---|
| Area / type | Data integrity / Confirmed bug |
| Evidence | `src/xml/formatter.ts:15-20, 86-97`; `src/xml/tokenizer.ts:3`; `src/xml/validation.ts:34-40`. Reproduced. |
| Problem | `<d><![CDATA[x]]></d>` gains a newline and indentation around the CDATA, so the element's value changes. Whitespace-only values are replaced, `xml:space="preserve"` is ignored, and an element holding only a literal non-breaking space (U+00A0) loses it. |
| Impact | Consumers that do not trim whitespace read different data. Red Hat's extension fixed the same [CDATA bug](https://github.com/redhat-developer/vscode-xml/issues/585) after a user's downstream system rejected files. |
| Recommendation | Treat an element containing text, CDATA or only whitespace as untouchable. Honour `xml:space`. Count only space, tab, CR and LF as whitespace. |
| Complexity / confidence | Medium / High |

**F-03: HTML formatting changes how pages render**

| Field | Detail |
|---|---|
| Area / type | Correctness / Confirmed bug |
| Evidence | `src/html/formatter.ts:19-32, 84-95`. Output reproduced; the visual effect follows from HTML whitespace rules and was not screenshotted. |
| Problem | `<span>a</span><span>b</span>` becomes two lines, which shows a new space. Content inside `<pre>` is re-indented. Whitespace in `<textarea>` changes. |
| Impact | Visible layout changes. The README says mixed content is preserved. |
| Recommendation | Preserve `<pre>` and `<textarea>`, and never add whitespace between inline elements. Or withdraw HTML (see section 9). |
| Complexity / confidence | High / High |

**F-04: valid HTML can grow enormously**

| Field | Detail |
|---|---|
| Area / type | Correctness, performance / Confirmed bug |
| Evidence | `src/html/formatter.ts:19-25`. Depth rises for every open tag, but HTML allows `<li>`, `<p>` and `<td>` to have no closing tag. Reproduced. |
| Problem | 4,000 list items without `</li>`, **88 KB in, 32 MB out**. |
| Impact | Can make the editor unusable. At 88 KB it also runs inline, not in the worker. |
| Recommendation | Implement HTML's optional closing tags, or refuse when tags do not balance. |
| Complexity / confidence | Medium / High |

**F-05: files over 50 MB cannot be formatted at all**

| Field | Detail |
|---|---|
| Area / type | Product / Confirmed platform limit |
| Evidence | VS Code 1.131 sets `_MODEL_SYNC_LIMIT` to 50 × 1024 × 1024. A 49 MB file opened normally. For a 51 MB file, extensions got "Files above 50MB cannot be synchronized with extensions" and no active editor. |
| Problem | The formatter is never offered the document. |
| Impact | The product promise fails for exactly the files its name suggests. |
| Recommendation | Document the limit now. Consider a file-to-file command later (section 9). |
| Complexity / confidence | Low to document, High to solve / High |

**F-06: HTML time grows quadratically**

| Field | Detail |
|---|---|
| Area / type | Performance / Confirmed bug |
| Evidence | `src/html/tokenizer.ts:264-267` copies and lowercases the entire rest of the file for each `<script>`, `<style>`, `<title>` and similar element. Reproduced. |
| Problem | In a fixed 4 MB file, 250, 1,000 and 4,000 scripts took 1.7 s, 6.1 s and 23.9 s. |
| Impact | 20 MB of realistic HTML took 26 s. 48 MB did not finish in 40 s. |
| Recommendation | Search forward from the cursor with a case-insensitive pattern. |
| Complexity / confidence | Low / High |

### Medium

| ID | Area | Finding | Type and evidence | Impact | Recommendation | Complexity / confidence |
|---|---|---|---|---|---|---|
| F-07 | IDE integration | The extension's own command may run another formatter | Bug. `extension.ts:33-35`. Reproduced in VS Code: with the built-in set as default, the built-in ran. With no JSON or HTML default, nothing was formatted and the command did not return within 4 s, consistent with VS Code's "choose a formatter" prompt | The "Large File Formatter" command does not guarantee Large File Formatter. On a `.txt` file it does nothing, silently | Call this formatter directly, and explain when a file is unsupported | Low / High |
| F-08 | Reliability | Worker failure does not fall back | Bug. `extension.ts:142` awaits without a catch; `:227-236` rejects. Reproduced in a mocked host with a missing worker file | Formatting fails, contrary to the README. Only errors caught inside the worker fall back | Catch it and tell the user. Do not repeat a huge job inline | Low / High |
| F-09 | UX | Fallback is reported as success | Bug. `fallbackUsed` is set in `extension.ts` and never read. Reproduced in a mocked host | Users see "Formatting Time: 2 ms" when nothing was formatted | Say "Not formatted" with the reason and line | Low / High |
| F-10 | Reliability | Cancelling does not stop work | Bug. The token is only checked before and after (`extension.ts:47, 56`). Reproduced in a mocked host: a small request waited 2.1 s behind a cancelled one, against 82 ms alone | Repeated attempts queue up | Terminate and restart the worker on cancel | Low / High |
| F-11 | Reliability | Old worker's exit can break a new one | Bug. `extension.ts:227-236`. Reproduced with simulated events, not seen naturally | A healthy request can be rejected after a crash | Ignore events from any worker that is not current | Low / High for logic, Low for frequency |
| F-12 | Compatibility | Declared VS Code 1.60 support is false | Bug. The bundle uses `require("node:worker_threads")`. VS Code 1.60 and 1.65 ship Node 14.16; `node:` in `require` needs 14.18, and global `performance` needs 16 | Should fail to load on 1.60–1.65. Not run there | Set `engines.vscode` to at least `^1.66.0`, and test the version you declare | Low / High |
| F-13 | Documentation | README claims do not match behaviour | Confirmed. See section 3.1 | Users decide on inaccurate information | Correct the text | Low / High |
| F-14 | Testing | Tests check very little | Risk. See section 8 | None of the bugs above would fail the suite | Add the content-preservation test first | Medium / High |
| F-15 | Performance | Memory follows token count, not file size | Risk. 48 MB inputs peaked at 1.3 GB (JSON) and 2.7 GB (XML) in Node. A **7 MB** file of plain numbers peaked at 2.1 GB | Pressure on machines with 8 GB, even for modest files | Remove the second tokenization and duplicate result; store offsets rather than text copies | Medium / High |
| F-23 | Performance | Number-heavy JSON may appear to hang | **Open risk.** 12 million numbers (24 MB) in an open editor had not finished after 60 s. The same content through the formatting API alone finished in 19 s at up to 3.2 GB. 3 million numbers in an editor took 7.3 s. In plain Node, 14 million ran out of memory and ended the process | Long wait with no reason given. Cause not established; I did not confirm the worker started in the 60 s run | Investigate after F-15; consider a token limit with a clear message | Medium / Low |

### Low and informational

| ID | Area | Finding | Severity, type and evidence | Impact | Recommendation | Complexity / confidence |
|---|---|---|---|---|---|---|
| F-16 | UX | A popup appears after every format by default | Low, improvement. `showFormatTiming` defaults to `true` | Repeated interruption; built-in formatters are silent on success | Default to off, or use the status bar | Low / High |
| F-17 | IDE integration | Disabled in Restricted Mode | Low, improvement. No `untrustedWorkspaces` declaration. From VS Code documentation, not run | Unavailable in untrusted folders | Declare support, since no workspace code is executed | Low / Medium |
| F-18 | Correctness | Concatenated JSON looks wrong | Low, bug. Two objects on separate lines become `}{` on one line. Reproduced | Hard to read; line-based tools break | Refuse, or keep one value per line | Low / High |
| F-19 | Correctness | Empty files gain a newline | Low, bug. Reproduced | Needless change | Leave empty input alone | Low / High |
| F-20 | Release | No CI, tags or GitHub releases | Low, improvement. No `.github` folder; `gh release list` is empty | Published versions cannot be traced to a commit | One workflow: type-check, lint, test, package | Low / High |
| F-21 | Dependencies | 51 advisories in development tools, **0 in what ships** | Informational. `pnpm audit`: 3 critical, 28 high, 17 moderate, 3 low; `--prod` reports none | None for users | Update tooling routinely | Low / High |
| F-22 | Code quality | Dead code | Low, improvement. `NUMBER_CONTINUE`, an empty `if` (`json/formatter.ts:107-113`), the worker's `edits`, all `diagnostics` | Misleads maintainers | Remove, or start using diagnostics | Low / High |

### 3.1 README claims checked

| Claim | Result |
|---|---|
| "Prevents accidental corruption" | False (F-01, F-02) |
| "Worker failures fall back to a safe main-thread pass" | False when the worker crashes or cannot load (F-08) |
| "Emits warnings for unterminated or invalid tokens" | They are computed and never shown |
| Normal formatters run on the "main thread (same as the editor)" | False for VS Code's JSON and HTML formatters, which use separate language-server processes |
| "Much lower formatting time" | Not true for JSON against the built-in formatter. XML and HTML comparisons not measured |
| 20.66 MB XML in 5,133 ms | Plausible. I measured 5,443 ms for 21.5M characters on a different file |
| "Preserve editor state (selections, cursors)" | False for minified JSON: the cursor moved from the middle to the last line. The built-in formatter also moved it. XML kept its place at 200 elements but not at 20,000 |
| "Computes the smallest replacement range" | Correct for a single range, but usually the whole file |
| "GitIngest is open source…" | Wrong project name, copied from elsewhere |
| GitHub Discussions link | Returns 404; Discussions are disabled |

### Concerns I tested and cleared

- **Windows line endings:** the extension computes a needless whole-file edit, but VS Code reduces it to nothing. A 1 MB formatted CRLF file stayed clean and unchanged.
- **Partial overwrites and disk errors:** not applicable, because the extension never writes files. VS Code handles saving.

---

## 4. Simplification opportunities

| Simplify | Why it is safe |
|---|---|
| Replace the second tokenization with a direct content comparison | Stronger check for less work. Verify that tokens cover all input and appear unchanged in the output |
| Return only the edit from the worker | The formatted text is currently sent back twice, then the edit is recomputed |
| Merge three identical `pipeline.ts` files into one function | XML and HTML pipelines are identical after renaming |
| Share the XML and HTML writer | The formatters differ only in token kinds. Do this **after** fixing F-02 and F-03, which may separate them |
| Merge three threshold settings into one | No reason found for different values. Keep the old keys working for one release |
| Remove the two popup settings | Not needed if success is quiet |
| Use normal language-specific settings and `editor.defaultFormatter` | Already native to VS Code |

Dependencies need no pruning. There are no runtime ones. `npm-run-all` only serves the watch script, and removing it is optional.

---

## 5. Performance

Machine: 8-core laptop, 16 GB, Windows 11. Fixtures were repeated to reach larger sizes, so results describe that content.

**Formatting engine alone** (Node 24, one run per size, new process each time; peak memory includes the test input)

| Input | JSON | XML | HTML |
|---|---|---|---|
| about 5 MB | 0.35 s, 276 MB peak | 0.85 s, 520 MB | 2.1 s, 372 MB |
| about 20 MB | 1.4 s, 657 MB | 3.6 s, 1.5 GB | **26 s**, 775 MB |
| about 48 MB | 3.0 s, 1.3 GB | 9.3 s, 2.7 GB | over 40 s, stopped |
| 7 MB, numbers only | **3.9 s, 2.1 GB** | n/a | n/a |

`JSON.parse` plus `JSON.stringify` took 0.44 s at 48 MB, about 7× faster. It is not a replacement: it alters large numbers and duplicate keys.

**Complete command in VS Code 1.131**

| File | This extension | Built-in JSON formatter |
|---|---|---|
| JSON, 0.9M characters (3 runs) | 451–572 ms | 393–402 ms |
| JSON, 4.4M (2 runs) | 766–804 ms | 796–865 ms |
| JSON, 17.7M (1 run) | 3,437 ms | 3,158 ms |
| XML, 5.4M (2 runs) | 1,341–1,472 ms | no built-in |
| XML, 21.5M (1 run) | 5,443 ms | no built-in |

**Does the worker help?** Yes. This is the longest pause of the extension host, which delays other extensions but not typing itself (VS Code 1.151.1, two runs each):

| File | Worker | Inline |
|---|---|---|
| XML, 5.4M | 76–84 ms | 907–917 ms |
| JSON, 4.4M | 99–138 ms | 277–307 ms |

Total time was similar in both modes. The remaining pause grows with size, reaching 444 ms for JSON at 17.7M characters, because copying text and applying the edit still happen outside the worker. Red Hat XML and Prettier were not benchmarked.

**Ranked improvements**

| Rank | Change | Expected effect | Complexity | Evidence |
|---|---|---|---|---|
| 1 | Fix raw-text search in HTML | Removes quadratic growth | Low | Measured |
| 2 | Drop the second tokenization | Less time and memory; amount not measured | Low | Code path confirmed |
| 3 | Return one edit from the worker | Fewer large copies | Low | Code path confirmed |
| 4 | Character codes instead of per-character patterns in JSON | Likely faster | Low | Hypothesis |
| 5 | Offsets instead of a text copy per token | Likely lower memory | Medium | Hypothesis |
| 6 | Streaming | Needed only above 50 MB, not to speed up normal use | High | Limit measured |

---

## 6. Product and user experience

1. **What does it do better than alternatives?** For JSON, nothing measurable today. For XML, it needs no setup, while VS Code has no built-in XML formatter.
2. **Is the value clear?** The name is clear, but the 50 MB limit contradicts it.
3. **Does it deliver?** On well-formed, data-style files, yes. Not on files with unusual content.
4. **Main frustrations:** choosing a default formatter, a popup each time, and no reason when nothing changes.
5. **Missing essentials:** a clear "line 41: unexpected `/`" message and working cancellation.

Improvements that add no bulk: a command that always works, quiet success, specific failure messages, and a plain limits section in the README.

### Compatibility

| Environment | Status |
|---|---|
| VS Code 1.151.1 | Behaviour checks verified, with the same results as 1.131 |
| VS Code 1.131 | Verified; 15 of 16 existing tests pass, one always skips |
| VS Code 1.60–1.65 | Expected to fail (F-12) |
| Other versions from 1.66 | Untested |
| Cursor 3.31 (based on VS Code 1.128) | Not exercised. No Cursor-specific risk seen in the code |
| Kiro 1.7 (uses Open VSX) | Not exercised |
| vscode.dev | Will not run; there is no browser build |

### Security and privacy

No runtime network access, command execution, telemetry or temporary files were found in the source. URLs appear only in documentation and package metadata. The realistic risk is integrity, not confidentiality.

---

## 7. Competitive landscape

Install counts are from the VS Code Marketplace on 27 December 2026. Competitor abilities are their own claims unless marked tested.

| Tool | Installs | Relevant strengths | Limits |
|---|---|---|---|
| VS Code built-in JSON | included | Tested: similar speed, keeps comments and big numbers | 50 MB limit |
| [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode) | 73.7M | Many languages | [Long-running slowness reports](https://github.com/prettier/prettier-vscode/issues/2999) |
| [Red Hat XML](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-xml) | 11.2M | Handles `xml:space`, many options, updated this week | Many settings; same 50 MB limit |
| [XML Tools](https://marketplace.visualstudio.com/items?itemName=DotJoshJohnson.xml) | 8.2M | Simple formatting | Last updated 2020 |
| [JSON Formatter – Lossless](https://marketplace.visualstudio.com/items?itemName=puzaricloud.json-formatter-lossless) | 15 | **Preserves every value, streams files over 50 MB, supports cancel, JSONC and JSONL** | Published 15 November 2026; JSON only; paid extras |
| [JSON Viewer & JSONL Editor](https://marketplace.visualstudio.com/items?itemName=utiltools.json-viewer-utiltools) | 2.3K | Trees, tables, queries | Viewer first |
| [Fast JSON & JSONL Viewer](https://marketplace.visualstudio.com/items?itemName=daucloud.vscode-json-viewer) | 929 | Indexed, very large JSONL | Viewer first |
| [vsc-lfs](https://marketplace.visualstudio.com/items?itemName=mbehr1.vsc-lfs) | 33K | Works around the 50 MB limit | Author calls it a hack; last updated 2021 |
| `jq`, `xmllint` | n/a | Scriptable | Leaves the editor; jq before 1.7 [rounds large integers](https://github.com/jqlang/jq/releases/tag/jq-1.7) |
| **Large File Formatter** | **695** (plus 1,744 Open VSX downloads) | XML, JSON, HTML, no setup | This report |

**What this means**

- The JSON position is closing. The lossless formatter, published in November, has almost exactly the message this project could have used. It has few users so far.
- Viewers for large JSON and JSONL are crowded. Competing there is not worthwhile.
- **Large XML is underserved.** I found formatters and I found viewers, but no lossless XML formatter that handles files over 50 MB. The search was limited to Marketplace queries, so treat this as strong but not conclusive.

### Demand evidence

| Need | Strength | Source |
|---|---|---|
| Extensions working above 50 MB | **Strong.** Open since 2017, 239 thumbs-up | [vscode#31078](https://github.com/microsoft/vscode/issues/31078), including one user with 200 MB logs. An early XML request there concerned an older 5 MB limit |
| Formatting must not alter values | **Moderate.** Specific, real breakage | [vscode-xml#585](https://github.com/redhat-developer/vscode-xml/issues/585) |
| Slow formatting | **Strong, but mostly about code** | [prettier-vscode#1333](https://github.com/prettier/prettier-vscode/issues/1333), 247 comments |
| Editor jumping after formatting large files | **Moderate** | [prettier-vscode#2883](https://github.com/prettier/prettier-vscode/issues/2883), 42 comments |
| Faster XML formatting specifically | **Weak.** The one matching report was [caused by another plugin](https://github.com/redhat-developer/vscode-xml/issues/1123) | |
| CSV, YAML or log formatting | Not evidenced here | |

---

## 8. Testing

I ran the existing suite in VS Code 1.131 from a scratch copy: **15 passed, 1 skipped, 0 failed**. Type-checking and lint also pass.

Gaps:

- Large-file tests only check that the output is not empty.
- "Deterministic output" tests never compare two runs.
- Nothing tests the provider, worker, edits, command, settings or cancellation.
- The skipped test needs `report-configuration.json`, which is not in the repository, though the changelog lists it.
- `sample-large.html` is never used.
- Large tests write into `src/test/generated`.

Recommended, in order:

1. **Content preservation:** every non-whitespace character survives, in order, for all formats. This alone exposes F-01.
2. **Value preservation:** parsed JSON and XML text values are equal before and after. This exposes F-02, which test 1 cannot.
3. **Stability:** formatting twice equals formatting once.
4. **Random mutation:** damage valid files and require "unchanged" or "content preserved".
5. **Golden files:** CDATA, comments, `pre`, inline elements, optional tags, CRLF, Unicode.
6. **Failure paths:** missing worker, crash, cancel, concurrent requests.
7. **Growth check:** doubling the input should roughly double the time. This is steadier in CI than fixed limits.

---

## 9. Future directions

### Where large files hurt, by type

| File type | Difficulty | Supported here? | Evidence |
|---|---|---|---|
| JSON | Minified single lines, exact numbers, 50 MB limit | Yes, unsafe on non-strict input | Competitor activity and tests above |
| XML | Whitespace-sensitive values, single-line feeds, 50 MB limit | Yes, can change values | vscode-xml#585; [a file that opened quickly only after `xmllint --format`](https://sourceforge.net/p/xml-copy-editor/bugs/92) |
| JSONL | One record per line, very large | No | Several active viewers |
| Logs | Extensions cannot filter them above 50 MB | No, and formatting is not the need | vscode#31078 |
| Minified or generated code | Slow formatting, cursor jumps | HTML only | Prettier issues above |
| CSV, large configuration files | Not evidenced in this research | No | None found |

People leave the editor mainly when a file passes 50 MB, usually for `jq` or `xmllint`.

### Unexpected ideas

| Idea | Why it is different | Status |
|---|---|---|
| **Format without opening** | A file-to-file command avoids the 50 MB limit and the cost of displaying the original | Realistic; exists for JSON, not found for XML |
| **Proof of no change** | Report how many values were compared and found identical | Realistic and cheap once F-01 and F-02 are fixed |
| **Dry run** | "This file is safe to format", with the first problem if not | Realistic, small |
| **Reversible view** | Show a formatted view while the file on disk stays minified | Speculative; close to a viewer, and VS Code has no direct support that I verified |

### Opportunity register

**1. Improvements to existing functionality**

| Opportunity | User problem | Target users | Existing alternatives | Differentiation | Value | Feasibility | Complexity | Maintenance | Recommendation |
|---|---|---|---|---|---|---|---|---|---|
| Never alter content | Cannot trust a formatter with data | Everyone | Built-in JSON; lossless JSON | Proof for XML too | High | High | Medium | Low | Explore first |
| Explain refusals by line | "Nothing happened" | Everyone | Lossless JSON formatter | Parity | High | High | Low | Low | Explore |
| Real cancellation | Stuck waiting | Large-file users | Some competitors | Parity | Medium | High | Low | Low | Explore |

**2. Small complementary capabilities**

| Opportunity | User problem | Target users | Existing alternatives | Differentiation | Value | Feasibility | Complexity | Maintenance | Recommendation |
|---|---|---|---|---|---|---|---|---|---|
| JSONC support | Comments are common | Config authors | Built-in | None | Medium | High | Low | Low | Explore |
| Minify | Reverse operation | API and data users | Several for JSON | Lossless XML minify | Medium | High | Low | Low | Defer |
| Format selection | Only one part matters | Large-file users | Built-in JSON | XML fragments | Medium | Medium | Medium | Medium | Defer |

**3. Potential differentiating features**

| Opportunity | User problem | Target users | Existing alternatives | Differentiation | Value | Feasibility | Complexity | Maintenance | Recommendation |
|---|---|---|---|---|---|---|---|---|---|
| Format a file over 50 MB to a new file | Extensions cannot see it | XML feeds, exports, integrations | JSON only, new; `xmllint` | **XML, inside the editor** | High | Medium | High | Medium | Prototype |
| Verified result: "1,204,331 values unchanged" | No evidence that data is intact | Regulated or integration work | None found | A checkable guarantee | Medium | High | Low | Low | Prototype |

The first item would run from the Explorer menu, read in chunks, write `name.formatted.xml` beside the original, and rename only when complete. The original is never touched. Drawbacks: the extension would write files for the first time, so disk space, encodings and interrupted runs become its responsibility. VS Code may also struggle to display the result.

**4. Longer-term directions**

| Opportunity | User problem | Target users | Existing alternatives | Differentiation | Value | Feasibility | Complexity | Maintenance | Recommendation |
|---|---|---|---|---|---|---|---|---|---|
| Command-line version of the engine | Same result in CI | Teams | `jq`, `xmllint` | Same guarantee | Low–Medium | High | Low | Medium | Defer |
| Outline for huge XML | Hard to navigate | XML users | Viewers | Weak | Medium | Medium | High | High | Defer |

**5. Deliberately rejected**

| Idea | Why |
|---|---|
| JSON or JSONL viewer | Crowded and a different product |
| CSV and log tools | No connection to formatting, no demand evidence here |
| Plugin system for formats | Three formats do not need one |
| AI features | No user problem identified |
| Automatic or adaptive modes | Harder to predict, which weakens trust |
| Bypassing the 50 MB limit with a virtual file system | Fragile; the existing example describes itself as a hack |

### Possible directions

| Direction | Vision and users | Differentiation | Technical impact | Risk | Upkeep |
|---|---|---|---|---|---|
| **A. Reliable formatter** | Trustworthy XML, JSON and HTML for everyone | Low; alternatives exist | Fix the findings | Hard to stand out | Low, though HTML is costly |
| **B. Lossless formatter for large structured data** | XML and JSON for integration, data and backend developers | **Highest found**, mainly XML | Fix, then add file-to-file streaming | File writing; JSON rival | Medium |
| **C. Large-file toolkit** | View, search and edit big files | Low; crowded | New interface and indexing | Loses focus | High |
| **D. Reusable engine** | Library and CLI | Unclear demand | API stability | No proven users | Medium |

The evidence favours B, reached through the A fixes, which every direction needs anyway. The choice belongs to the maintainer.

**The HTML question.** HTML is the hardest format to do safely, accounts for three of the six most serious findings, and competes with VS Code's own formatter. Options are to fix it properly, mark it experimental, or remove it. It has been public since August, so removal could affect current users.

### The central question

**Why would someone choose this extension?** "It formats XML and JSON of any size and shows that no value changed." That is useful, testable, and I found nobody offering it for XML. It is not true today.

- **Become:** the formatter people trust with data they cannot afford to alter.
- **Do not become:** a viewer, a general toolkit, or a Prettier alternative.
- **Strongest demand evidence:** working above 50 MB, then preserving values.
- **Interesting but low value:** adaptive modes, plugins, further worker tuning for JSON.
- **Smallest meaningful step:** a release that refuses to change anything it cannot prove is safe.

---

## 10. Recommended roadmap

**Priority 0: data integrity (suggested 0.2.1)**

| Item | Fixes | Depends on | Value | Risk | Accept when |
|---|---|---|---|---|---|
| Content and value preservation tests | F-14 | Nothing | Proves the rest | None | They fail on today's code |
| JSON refuses unknown input | F-01 | Tests | Stops data loss | Files once "formatted" now refuse | 0 silent changes in the mutation test |
| XML protects values | F-02 | Tests | Stops value changes | Some output looks less indented | Text values equal before and after |
| Show refusals | F-09 | Nothing | Honest results | Extra messages | Reason and line shown |
| HTML: contain, mark experimental or withdraw | F-03, F-04 | Maintainer decision | Stops layout damage | Affects current HTML users | Depends on choice |
| Correct the README | F-05, F-13 | Behaviour above | Honest promise | None | Each claim has a test or measurement |

**Priority 1: reliability**

| Item | Fixes | Depends on | Value | Risk | Accept when |
|---|---|---|---|---|---|
| Worker fallback, cancellation and restart | F-08, F-10, F-11 | Nothing | Predictable behaviour | Concurrency mistakes | Failure-path tests pass |
| Command runs this formatter | F-07 | Nothing | Works on first use | Low | Works with another default set |
| Linear HTML search | F-06 | HTML decision | Removes the slowdown | Low | Doubling size roughly doubles time |
| Honest engine version | F-12 | Nothing | No broken installs | Drops versions that already fail | Tests pass on the declared minimum |

**Priority 2: maintainability**

| Item | Fixes | Depends on | Value | Risk | Accept when |
|---|---|---|---|---|---|
| Remove second tokenization and duplicate result | F-15 | New content check | Less memory and time | Weaker check if done first | Peak memory measurably lower, all tests pass |
| Investigate number-heavy JSON | F-23 | Item above | No unexplained waits | Low | Finishes, or refuses with a reason |
| CI, tags and releases | F-20 | Nothing | Traceable versions | None | Every release has a tag and a passing run |
| Merge pipelines and thresholds, remove dead code | F-22 | Tests | Less to maintain | Low | Output identical on all golden files |
| Quiet popup, Restricted Mode, small JSON fixes | F-16 to F-19 | Nothing | Feels native | Some users may like the popup | Checked in VS Code |
| Verify Cursor and Kiro | Compatibility | Priority 0 | Honest support claims | None | Same checks pass in each |

**Priority 3: optional**

| Item | Depends on | Value | Risk | Accept when |
|---|---|---|---|---|
| Prototype XML file-to-file formatting above 50 MB | Direction B and Priority 0 | Main differentiator | Extension writes files for the first time | Values identical on a 500 MB file, with bounded memory |
| JSONC | F-01 | Wider use | Comment placement | Comments preserved in golden files |
| Minify, format selection | Priority 0 | Convenience | Scope growth | Users ask for it |

---

## 11. What should not change

- Token-based formatting that never converts values.
- Zero runtime dependencies and the 22 KB package.
- The pure, VS Code-free formatting functions.
- One persistent worker for large files.
- Letting VS Code own reading, saving and undo for normal documents.
- Returning the original text when unsure. The principle is right; the check needs to be stronger.
- The `files` list in `package.json`, which already keeps source maps and tests out of the package.
- `esbuild` and strict TypeScript.

---

## 12. Final assessment

1. **Is the architecture appropriate?** Yes, up to 50 MB. Anything larger needs a separate file-based path.
2. **Is the core genuinely efficient?** Adequate for JSON and XML, though memory-heavy. Not for HTML.
3. **Are there data-integrity concerns?** Yes, serious and reproduced: F-01 to F-04.
4. **Is anything overengineered?** Slightly: double tokenization, three thresholds, unused diagnostics. The larger issue is misplaced effort in validation.
5. **What can be removed?** The second tokenization, duplicate edits, two threshold settings, two popup settings, dead code.
6. **Biggest performance gains?** The HTML search, then fewer copies.
7. **Most important missing tests?** Content preservation, value preservation, worker failure.
8. **Ready for further development?** Yes, the code is easy to work with. New features should wait for Priority 0.
9. **What first?** The preservation tests, then make JSON and XML refuse unsafe changes.
10. **What stays untouched?** Section 11.

---

## 13. Method and limits

- **History:** 12 commits, two merged pull requests, no issues, tags or releases.
- **Corrected during the audit:** an early stall measurement missed inline pauses, so I repeated it with a second method. Only the repeated figures are used for the worker comparison.
- **Not verified:** VS Code versions other than 1.131 and 1.151.1, Cursor, Kiro, macOS, Linux, remote workspaces, Red Hat or Prettier speed, and HTML rendering in a browser.
- **Benchmarks** came from one machine, with one to three runs each. Treat small differences as noise.

## 14. Outcome

The maintainer chose to deliver the fixes and the recommended features together in 0.3.0, including proper HTML support. This document describes 0.2.0 and is kept as the record behind that release.
