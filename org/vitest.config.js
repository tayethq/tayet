// Test files run one at a time: the names integration suite restarts the org container, which would
// cut the requests of any other suite running beside it against the same stack.
import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { fileParallelism: false } })
