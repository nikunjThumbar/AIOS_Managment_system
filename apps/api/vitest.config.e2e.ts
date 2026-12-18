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
    // The tests register their own organizations; the closed-registration test turns this off for itself.
    env: { ALLOW_REGISTRATION: 'true', DATABASE_URL: 'file:./test.db', STORAGE_DIR: './test-storage' },
    // A fresh database (test.db) is built before the tests, so they never touch the real one.
    globalSetup: ['./test/global-setup.ts'],
  },
});
