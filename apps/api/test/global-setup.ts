import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';

/**
 * The integration tests get their own database, created fresh for every run, so they can never
 * touch the real one (running them marks running tasks as interrupted and registers throwaway users).
 */
export const TEST_DB_FILE = 'test.db';

export default function setup() {
  for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(`${TEST_DB_FILE}${suffix}`, { force: true });
  rmSync('test-storage', { recursive: true, force: true }); // test images live apart from the real ones
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: `file:./${TEST_DB_FILE}` },
    stdio: 'pipe',
  });
}
