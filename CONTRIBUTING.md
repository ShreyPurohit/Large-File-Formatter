# Contributing

Thanks for your interest in improving Large File Formatter.

## Development setup

1. Install [Node.js](https://nodejs.org/) 22+.
2. Install [pnpm](https://pnpm.io/installation).
3. Install dependencies:
    - `pnpm install`
4. Build once:
    - `pnpm run compile`

## Run locally in VS Code

1. Open this repository in VS Code.
2. Run the `Run Extension` launch configuration (or press `F5`).
3. In the Extension Development Host window, open an XML, JSON, or HTML file.
4. Run `Format Document` or use:
    - `Large File Formatter: Format Current Document`

## Useful scripts

- `pnpm run compile` - type check, lint, then bundle extension code.
- `pnpm run package` - production bundle used for publishing.
- `pnpm run check-types` - TypeScript type checking only.
- `pnpm run lint` - ESLint checks.
- `pnpm run test` - run all tests in VS Code. Set `VSCODE_TEST_VERSION` to use a specific version. Close or leave other test windows alone while it runs: the undo test needs keyboard focus.
- `pnpm run format` - format project files with Prettier.

## How the code is organised

- `src/engine` - the formatters. No VS Code or file access, so everything here is tested directly.
    - `json/formatter.ts` checks and writes JSON in one pass.
    - `markup/` reads XML and HTML twice: first to find where whitespace may change, then to write.
    - `fingerprint.ts` compares input and output independently of the formatters.
- `src/worker` - the worker thread, the client that runs one job at a time, and file-to-file formatting.
- `src/documentFormatting.ts`, `src/fileFormatting.ts` - the VS Code side.

## Code guidelines

- Keep changes focused and small.
- Preserve the formatter's guarantees:
    - Every non-whitespace character is copied unchanged, in order.
    - Input that is not understood is refused with a position, never repaired.
    - Formatting a formatted document changes nothing.
- Prefer explicit, readable TypeScript over clever shortcuts.
- Add or update tests when behavior changes.

## Pull request checklist

Before opening a PR, make sure:

- [ ] Code compiles: `pnpm run compile`
- [ ] Lint passes: `pnpm run lint`
- [ ] Tests pass: `pnpm run test`
- [ ] README/settings/commands are updated if user-facing behavior changed
- [ ] Changelog entry is added when appropriate

## Releasing

1. Set the version in `package.json` and add a dated section to `CHANGELOG.md`.
2. Optional: run the **Release** workflow from the Actions tab for a trial. It publishes nothing unless you tick the box.
3. Push a tag such as `v0.3.0`. The workflow runs all checks and creates the GitHub release with the package attached.
4. Publish that package with `npx vsce publish --packagePath <file>` and `npx ovsx publish <file>`.

## Reporting issues

When filing a bug, include:

- Extension version
- VS Code version
- Repro steps
- Expected result vs actual result
- Sample file (minimal repro) when possible

Large files can be sanitized or reduced, but keep the structure needed to reproduce the issue.
