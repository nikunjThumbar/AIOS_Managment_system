import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // All e2e files share one database, and app startup marks running tasks/workflows as interrupted,
    // so files must not run at the same time.
    fileParallelism: false,
  },
});
