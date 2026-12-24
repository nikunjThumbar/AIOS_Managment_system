// Creates apps/api/.env with fresh secrets, or fills in missing secrets in an existing one. Never overwrites what is set.
// Usage: npm run setup
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const api = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'api');
const envFile = join(api, '.env');
if (!existsSync(envFile)) {
  copyFileSync(join(api, '.env.example'), envFile);
  console.log('Created apps/api/.env');
}
let text = readFileSync(envFile, 'utf8');
const fill = (key, value) => {
  const re = new RegExp(`^${key}=(.*)$`, 'm');
  const m = re.exec(text);
  if (m && m[1].replace(/^"|"$/g, '').trim()) return console.log(`${key}: already set, left as it is`);
  text = m ? text.replace(re, `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;
  console.log(`${key}: generated`);
};
fill('JWT_SECRET', randomBytes(48).toString('base64url'));
fill('ENCRYPTION_KEY', randomBytes(32).toString('base64'));
writeFileSync(envFile, text);
console.log('\nKeep a copy of ENCRYPTION_KEY somewhere safe (a password manager): without it saved AI provider keys cannot be read.');
