import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { NODE_ENV: 'test', LOG_LEVEL: 'warn' },
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // each test file gets its own in-memory database; run them one at a time to keep memory low
    fileParallelism: false,
  },
});
