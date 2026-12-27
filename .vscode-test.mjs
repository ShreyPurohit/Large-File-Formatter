import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
    files: ['out/test/unit/*.test.js', 'out/test/host/*.test.js'],
    version: process.env.VSCODE_TEST_VERSION ?? 'stable',
    mocha: { ui: 'tdd', timeout: 30_000 },
});
