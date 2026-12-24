// Removes leftover automated-test data from the database: workspaces whose members ALL have @test.local
// addresses (the tests create these), together with their data, and those test users.
// Real workspaces are never touched. By default it only shows what it would delete.
// Usage: npm run clean:tests               (show only)
//        npm run clean:tests -- --yes      (delete; make a backup first: npm run backup)
//        node scripts/clean-test-data.mjs --db path/to/copy.db --yes   (try it on a copy)
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps', 'api');
const apply = process.argv.includes('--yes');
const dbIdx = process.argv.indexOf('--db');

const env = {};
if (existsSync(join(api, '.env')))
  for (const line of readFileSync(join(api, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^"|"$/g, '');
  }
const dbFile = dbIdx > 0 ? resolve(process.argv[dbIdx + 1]) : resolve(api, (env.DATABASE_URL ?? 'file:./dev.db').replace(/^file:/, ''));
const storageEnv = env.STORAGE_DIR;
const storage = storageEnv ? (isAbsolute(storageEnv) ? storageEnv : resolve(api, storageEnv)) : join(api, 'storage');

const require = createRequire(join(api, 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(dbFile, { readonly: !apply, fileMustExist: true });
db.pragma('foreign_keys = ON');

// A workspace is test data only if it has members and every one of them is a @test.local address.
const testOrgs = db
  .prepare(
    `SELECT o.id, o.name FROM Organization o
     WHERE EXISTS (SELECT 1 FROM Membership m WHERE m.organizationId = o.id)
       AND NOT EXISTS (SELECT 1 FROM Membership m JOIN User u ON u.id = m.userId WHERE m.organizationId = o.id AND u.email NOT LIKE '%@test.local')`,
  )
  .all();
const keep = db
  .prepare(`SELECT o.name, (SELECT COUNT(*) FROM Membership m WHERE m.organizationId = o.id) members FROM Organization o WHERE o.id NOT IN (${testOrgs.map(() => '?').join(',') || "''"})`)
  .all(...testOrgs.map((o) => o.id));

console.log(`Database: ${dbFile}`);
console.log(`Test workspaces to remove: ${testOrgs.length}`);
console.log(`Workspaces that stay (${keep.length}): ${keep.map((k) => `${k.name} (${k.members} member${k.members === 1 ? '' : 's'})`).join(', ') || 'none'}`);
if (!apply) {
  console.log('\nNothing was deleted. Make a backup (npm run backup), then run again with --yes to delete.');
  process.exit(0);
}

const before = { users: db.prepare('SELECT COUNT(*) n FROM User').get().n, orgs: db.prepare('SELECT COUNT(*) n FROM Organization').get().n };
// Some tables refuse to lose a row that others still point to, so each workspace's rows are removed in
// rounds: tables that cannot go yet are retried after the ones that point at them are gone.
const orgTables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_prisma%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name <> 'Organization'")
  .all()
  .map((r) => r.name)
  .filter((t) => db.prepare(`PRAGMA table_info("${t}")`).all().some((c) => c.name === 'organizationId'));

function removeWorkspace(id) {
  let pending = orgTables;
  for (let round = 0; pending.length; round++) {
    const stuck = [];
    for (const t of pending) {
      try {
        db.prepare(`DELETE FROM "${t}" WHERE organizationId = ?`).run(id);
      } catch {
        stuck.push(t);
      }
    }
    if (stuck.length === pending.length || round > 20) throw new Error(`Could not remove ${stuck.join(', ')} for workspace ${id}`);
    pending = stuck;
  }
  db.prepare('DELETE FROM Organization WHERE id = ?').run(id);
}

db.transaction(() => {
  for (const o of testOrgs) removeWorkspace(o.id);
  // Test users left without any workspace.
  db.prepare("DELETE FROM User WHERE email LIKE '%@test.local' AND id NOT IN (SELECT userId FROM Membership)").run();
})();
const after = { users: db.prepare('SELECT COUNT(*) n FROM User').get().n, orgs: db.prepare('SELECT COUNT(*) n FROM Organization').get().n };
try { db.exec('VACUUM'); } catch { console.log('(file not compacted because the database is in use; harmless)'); }
db.close();

// Image files belong to the real storage folder, so they are only touched when cleaning the real database (not a --db copy).
let files = 0;
if (dbIdx < 0)
  for (const o of testOrgs) {
    const dir = join(storage, o.id);
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      files++;
    }
  }
console.log(`Deleted: ${before.orgs - after.orgs} workspaces, ${before.users - after.users} users, ${files} image folders${dbIdx >= 0 ? ' (image files are not touched when working on a copy)' : ''}.`);
console.log(`Now: ${after.orgs} workspaces, ${after.users} users.`);
