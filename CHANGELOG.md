# Change Log

All notable changes to the "large-file-formatter" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

## [0.3.0] - 2026-12-27

The formatters were rewritten. 0.2.0 could remove or change content in some files; updating is recommended.

### Fixed

- **JSON:** characters that are not valid JSON were silently removed. The document is now left unchanged and the line is reported.
- **XML:** CDATA, whitespace-only values, non-breaking spaces and `xml:space="preserve"` areas could be changed.
- **HTML:** spacing around inline elements and inside `pre` and `textarea` could be changed.
- **HTML:** lists without `</li>` could grow to many times their size, and pages with many scripts became very slow.
- The command now uses this formatter even when another one is the default.
- Cancelling now stops the work. Previously the next format had to wait for it.
- A crashed worker no longer makes the next format fail.
- The extension's own commands keep the cursor on the same text in large documents. With VS Code's Format Document and format on save, VS Code still moves it to the end when there are more than about 1,000 changes.

### Added

- **Format to New File** for JSON and XML files of any size, including those above VS Code's 50 MB limit for extensions.
- **Minify Current Document.**
- **JSON with Comments** (`jsonc`). Comments and trailing commas are kept in JSON too.
- **Format Selection** for one complete JSON value or XML element.

### Changed

- Memory use no longer grows with the number of tokens, and formatting is faster.
- HTML is only indented between block elements. Lines with text or inline elements stay as written.
- XML and HTML that cannot be read reliably is reported instead of formatted partly.
- `showFormatTiming` is now off by default.
- `workerThresholdBytes` applies to all languages. `jsonWorkerThresholdBytes` and `htmlWorkerThresholdBytes` are deprecated but still work.
- Requires VS Code 1.75 or later.

### Removed

- The `showFormatDetails` setting. The timing message always shows the details that matter.

## [0.2.0] - 2026-08-03

### Added

- **HTML formatting support.** Format large HTML files with the same worker-thread pipeline as XML/JSON (tokenize → format → validate → minimal edits).
- **HTML-aware tokenizer.** Handles DOCTYPE, comments, void elements (`br`, `img`, …), and raw-text elements (`script`, `style`, `textarea`, `title`, …) without parsing inner markup.
- **Per-language worker threshold for HTML.** New setting `large-file-formatter.htmlWorkerThresholdBytes` (default 131072).
- **Activation for HTML.** Extension activates on `onLanguage:html`.
- **Shared language dispatcher.** `formatDocument` / language labels / threshold keys in `common/pipelines.ts` so XML, JSON, and HTML share one registration path.

## [0.1.1] - 2026-03-11

### Fixed

- **JSON empty arrays and objects.** Empty `[]` and `{}` are now kept on one line instead of being split across lines with wrong indentation (e.g. `[\n  ]`). Fixes formatting of large JSON files with many empty arrays/objects (e.g. report-configuration-style documents).
- **Indentation after empty blocks.** Depth is no longer decremented when closing an empty block, so the next key keeps correct indentation.

### Changed

- **JSON formatter:** Empty-block handling now uses an explicit stack (`emptyBlockStack`) instead of inferring from the last output chunk, so behavior is robust against future formatter changes.
- **`isEmptyBlock`:** Bounds check added and documented; returns `false` when the next token is out of range.

### Added

- **Tests:** `report-configuration.json` format-and-validate test; JSON empty-block tests (root/nested/mixed); assertion that formatted output is parseable JSON.

## [0.1.0]

### Added

- **JSON formatting support.** Format large JSON files with the same worker-thread pipeline as XML (tokenize → format → validate → minimal edits).
- **Modular architecture for multiple languages.** Shared worker, shared types (`FormatOptions`, `FormatResult`, `Diagnostic`), and `common/edits` so adding more languages (e.g. HTML) is straightforward.
- **Per-language worker threshold.** New setting `large-file-formatter.jsonWorkerThresholdBytes` (default 131072); XML continues to use `workerThresholdBytes`.
- **Activation for JSON.** Extension activates on `onLanguage:json` in addition to `onLanguage:xml`.
- **Updated format success message.** Shows File Size, Tokens, Formatting Time, Worker Thread, and Memory Mode in a clear multi-line format.

### Changed

- **Single worker with language dispatch.** One worker at `dist/worker/formatWorker.js` handles both XML and JSON; request includes `language: 'xml' | 'json'`.
- **Extension:** Generic `FormatWorkerClient`, `toFormatOptions(language, options)`, and `createFormatProvider(language, workerClient)` for XML and JSON.
- **Build:** esbuild now bundles both the extension and the worker; `dist/worker` is created and populated on compile.
- **VS Code engine:** Lowered to `^1.60.0` for broader compatibility.
- **Package contents:** `files` in package.json set to `dist/**/*.js` so source maps are not included in the VSIX.

### Removed

- **Benchmark command.** `large-file-formatter.benchmarkCurrentDocument` and its registration have been removed.
- **XML-only edits module.** Edits logic lives only in `src/common/edits.ts`; `src/xml/edits.ts` removed.
- **.npmrc** with deprecated `enable-pre-post-scripts` (was causing npm warning).

---

## [0.0.1]

- Initial release of Large File Formatter.
- Added XML document formatting support.
- Added large-file performance path using worker-thread formatting.
- Added structural validation with safe fallback to original content.
