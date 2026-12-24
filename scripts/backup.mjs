// Backs up everything AIOS needs to come back: the database, uploaded/generated images and the settings (.env, which holds the encryption key).
// Usage: npm run backup                 -> backups/aios-YYYY-MM-DD_HHMM/
//        npm run backup -- --to D:\Backups   (another drive or a synced folder)
// Keeps the newest 14 backups. Restore: stop AIOS, copy dev.db, storage and .env back into apps/api, start AIOS.
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps', 'api');
const KEEP = Number(process.env.BACKUPS_KEEP) || 14;

const toIdx = process.argv.indexOf('--to');
const target = resolve(toIdx > 0 ? process.argv[toIdx + 1] : join(root, 'backups'));

const env = {};
if (existsSync(join(api, '.env')))
  for (const line of readFileSync(join(api, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^"|"$/g, '');
  }

const dbUrl = process.env.DATABASE_URL ?? env.DATABASE_URL ?? 'file:./dev.db';
if (!dbUrl.startsWith('file:')) {
  console.error(`This backup script handles SQLite only (DATABASE_URL is ${dbUrl.split(':')[0]}). Use pg_dump for PostgreSQL.`);
  process.exit(1);
}
const dbFile = resolve(api, dbUrl.slice(5));
if (!existsSync(dbFile)) {
  console.error(`Database not found: ${dbFile}`);
  process.exit(1);
}
const storageEnv = process.env.STORAGE_DIR ?? env.STORAGE_DIR;
const storage = storageEnv ? (isAbsolute(storageEnv) ? storageEnv : resolve(api, storageEnv)) : join(api, 'storage');

const now = new Date();
const p2 = (n) => String(n).padStart(2, '0');
const name = `aios-${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}${p2(now.getMinutes())}`;
const dest = join(target, name);
await mkdir(dest, { recursive: true });

// SQLite's own backup call makes a consistent copy even while AIOS is running.
const require = createRequire(join(api, 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(dbFile, { readonly: true, fileMustExist: true });
await db.backup(join(dest, 'dev.db'));
db.close();

if (existsSync(storage)) await cp(storage, join(dest, 'storage'), { recursive: true });
if (existsSync(join(api, '.env'))) await cp(join(api, '.env'), join(dest, 'env.txt'));
await writeFile(
  join(dest, 'README.txt'),
  'AIOS backup.\n\nThis folder contains env.txt, which holds your secret keys (including the key that decrypts saved AI provider keys).\nKeep it somewhere private. Do not email it or put it in a shared folder.\n\nRestore: stop AIOS, copy dev.db and storage into apps/api, copy env.txt to apps/api/.env, start AIOS.\n',
);

const size = async (dir) => {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) total += (await stat(join(e.parentPath, e.name))).size;
  return total;
};
console.log(`Backup saved: ${dest} (${(await size(dest) / 1024 / 1024).toFixed(1)} MB)`);

const old = (await readdir(target)).filter((d) => /^aios-\d{4}-\d{2}-\d{2}_\d{4}$/.test(d)).sort().reverse().slice(KEEP);
for (const d of old) await rm(join(target, d), { recursive: true, force: true });
if (old.length) console.log(`Removed ${old.length} older backup(s); keeping the newest ${KEEP}.`);
