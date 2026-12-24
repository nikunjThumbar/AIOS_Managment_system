// Checks whether this AIOS installation is ready to be shared with colleagues, and says what to fix.
// Usage: npm run doctor
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps', 'api');
const results = [];
const ok = (t) => results.push(['OK  ', t]);
const warn = (t) => results.push(['WARN', t]);
const bad = (t) => results.push(['FIX ', t]);

const env = {};
if (existsSync(join(api, '.env')))
  for (const line of readFileSync(join(api, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^"|"$/g, '');
  }
else bad('apps/api/.env is missing. Copy apps/api/.env.example to apps/api/.env and fill it in.');

if (Number(process.versions.node.split('.')[0]) >= 20) ok(`Node.js ${process.versions.node}`);
else bad(`Node.js ${process.versions.node} is too old. Install Node 20 or newer.`);

const secret = env.JWT_SECRET ?? '';
if (secret.length >= 32) ok('JWT_SECRET is strong');
else bad(`JWT_SECRET is ${secret.length} characters; use at least 32. Make one:  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`);

const key = Buffer.from(env.ENCRYPTION_KEY ?? '', 'base64');
if (key.length === 32) ok('ENCRYPTION_KEY is set (keep a copy somewhere safe: without it saved AI keys cannot be read)');
else bad('ENCRYPTION_KEY is missing or not 32 bytes. Make one:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');

if (env.ALLOW_REGISTRATION === 'true') warn('ALLOW_REGISTRATION=true: anyone who can reach the site can create a workspace. Remove it once your team is set up.');
else ok('Public registration is closed (colleagues are added by an administrator)');

if (env.SMTP_URL) ok('Email (SMTP_URL) is set up: approval emails will be sent');
else warn('No SMTP_URL: approval notifications by email and the send_email tool will not work (the in-app badge still does)');

if (existsSync(join(api, 'dist', 'main.js')) && existsSync(join(root, 'apps', 'web', '.next', 'BUILD_ID'))) ok('Production build found');
else warn('Not built for production yet. Run:  npm run build');

try {
  const require = createRequire(join(api, 'package.json'));
  const Database = require('better-sqlite3');
  const dbFile = resolve(api, (env.DATABASE_URL ?? 'file:./dev.db').replace(/^file:/, ''));
  const db = new Database(dbFile, { readonly: true, fileMustExist: true });
  const users = db.prepare('select count(*) n from User').get().n;
  const org = db.prepare("select count(*) n from Membership where role in ('OWNER','ADMIN')").get().n;
  ok(`Database found: ${users} user(s), ${org} owner/admin account(s)`);
  // The sample login that older versions published in the repository must not stay in use.
  try {
    const bcrypt = require('bcryptjs');
    const demo = db.prepare("select passwordHash from User where email = 'demo@aios.test'").get();
    if (demo && bcrypt.compareSync('demo-pass-123', demo.passwordHash))
      bad('The account demo@aios.test still uses the password that was published in the repository. Change it now: sign in, Settings → Change my password.');
  } catch {
    /* bcryptjs not available: skip */
  }
  if (org < 2) warn('Only one owner/admin. Add a second one so you are not locked out if someone is away (Settings → Members).');
  db.close();
} catch (e) {
  bad(`Database cannot be opened: ${e.message}`);
}

const backups = join(root, 'backups');
if (existsSync(backups)) {
  const dirs = readdirSync(backups).filter((d) => d.startsWith('aios-')).sort();
  const last = dirs.at(-1);
  const ageDays = last ? (Date.now() - statSync(join(backups, last)).mtimeMs) / 86_400_000 : Infinity;
  if (last && ageDays < 2) ok(`Latest backup: ${last}`);
  else warn(`Latest backup is ${last ? `${ageDays.toFixed(0)} days old` : 'missing'}. Run:  npm run backup   (and schedule it daily, see docs/DEPLOY.md)`);
} else warn('No backups yet. Run:  npm run backup   (and schedule it daily, see docs/DEPLOY.md)');

for (const [tag, text] of results) console.log(`${tag}  ${text}`);
const fixes = results.filter((r) => r[0] === 'FIX ').length;
console.log(fixes ? `\n${fixes} thing(s) to fix before sharing AIOS.` : '\nReady to share. Read the WARN lines if there are any.');
process.exit(fixes ? 1 : 0);
