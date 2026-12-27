# Large File Formatter

Formats **JSON**, **XML** and **HTML** in VS Code without changing your content, including JSON and XML files over 50 MB.

## What it promises

- **Only whitespace changes.** Every other character is copied as it is: large numbers, escapes, comments, CDATA, attribute quotes. The result is compared with the original before it is used.
- **If it doesn't understand the file, it doesn't touch it.** You get the line and the reason, and the document stays as it was.
- **Whitespace that matters is kept.** Text in XML elements, `xml:space="preserve"`, and spacing around inline HTML are left alone.
- **The editor stays usable.** Documents of 128 KB and more are formatted on a separate thread, and large jobs can be cancelled.

## Commands

| Command                                         | What it does                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `Large File Formatter: Format Current Document` | Formats the open document, whichever formatter is your default           |
| `Large File Formatter: Minify Current Document` | Removes whitespace that carries no meaning; comments are kept            |
| `Large File Formatter: Format to New File...`   | Formats a JSON or XML file on disk into a new file; also in the Explorer |

VS Code's own **Format Document** and format on save work too. In large documents, prefer the command above: it keeps your cursor in place, which VS Code's own action does not. If you have several formatters installed, choose this one with **Format Document With...**. **Format Selection** works for JSON and XML when you select one complete value or element.

## Files over 50 MB

VS Code does not share documents above 50 MB with extensions, so no extension can format them in the editor. Use **Format to New File...** instead. It reads the file in pieces, so it does not need to fit in memory, and it never overwrites the original. JSON and XML in UTF-8 or a single-byte encoding such as ISO-8859-1 are supported; UTF-16 is not.

## What to expect per language

- **JSON and JSON with Comments:** comments and trailing commas are kept. Anything else outside the JSON standard, such as single quotes or `NaN`, is reported instead of guessed at. JSON Lines is not supported.
- **XML:** only elements that contain nothing but other elements are indented. Documents that are not well formed are reported.
- **HTML:** indentation is added only between block elements such as `div`, `ul` and `table`. Lines with text or inline elements stay as written, as do `pre`, `textarea`, `script` and `style`, and parts where closing tags such as `</li>` are left out. This formatter does not wrap lines or format embedded CSS and JavaScript. It cannot see your stylesheets: if CSS turns a block element into `inline-block`, or sets `white-space: pre` in a stylesheet, added whitespace can become visible.

## Settings

| Setting                                     | Default  | Description                                                     |
| ------------------------------------------- | -------- | --------------------------------------------------------------- |
| `large-file-formatter.insertFinalNewline`   | `true`   | End formatted documents with a line break                       |
| `large-file-formatter.workerThresholdBytes` | `131072` | Documents of at least this size are formatted on another thread |
| `large-file-formatter.showFormatTiming`     | `false`  | Show size, duration and number of items checked after a format  |

Indentation follows the editor's tab settings.

## Measured performance

One run each on one Windows 11 computer with VS Code 1.151. Your numbers will differ.

| Input                                      | Time  |
| ------------------------------------------ | ----- |
| JSON, 18 million characters, in the editor | 2.9 s |
| XML, 21 million characters, in the editor  | 4.3 s |
| XML, 296 MB, to a new file                 | 30 s  |

The last one was measured in Node.js, outside VS Code, and used about 300 MB of memory at its peak.

VS Code itself needs a moment to apply a large change, during which the editor can pause.

## Contributing

[Report a problem or suggest something](https://github.com/ShreyPurohit/Large-File-Formatter/issues), or see [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup.

## License

[MIT](LICENSE)
