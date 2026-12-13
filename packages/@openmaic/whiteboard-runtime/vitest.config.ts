import { defineConfig } from 'vitest/config';

// Without a config here, Vitest walks up to the repository root config, which only includes
// tests/**, and finds nothing in this package.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
