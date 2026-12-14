import { defineConfig } from 'vitest/config'

// §0.3.5 adj. 1: unit tests run on the source. `dedupe` keeps one SDK when shared/ has its own
// node_modules (measured: without it, "Multiple matrix-js-sdk entrypoints detected!"). Pool forks:
// the store code chdirs (node-indexeddb resolves `${cwd}/indexeddb`), and workers refuse chdir.
// Tests that spawn the sidecar run dist/cli.js, built by `pretest`.
export default defineConfig({
  resolve: { dedupe: ['matrix-js-sdk', '@matrix-org/matrix-sdk-crypto-wasm'] },
  test: {
    include: ['test/**/*.test.ts'],
    pool: 'forks',
    // Runner load can overrun Vitest's 1 s poll window (third failure at slack-http-actions.test.ts:663 in issue #7). A longer window only delays reporting persistent failures.
    expect: { poll: { timeout: 10_000 } },
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
