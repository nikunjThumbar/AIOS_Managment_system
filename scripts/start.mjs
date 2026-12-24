// Starts AIOS in production mode: the API (on this computer only) and the web app (open to the network).
// Usage: npm run build   (once, and after every update)   then   npm start
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps', 'api');
const web = join(root, 'apps', 'web');

if (!existsSync(join(api, 'dist', 'main.js')) || !existsSync(join(web, '.next', 'BUILD_ID'))) {
  console.error('AIOS is not built yet. Run:  npm run build   and then   npm start');
  process.exit(1);
}

const apiPort = process.env.API_PORT ?? '4000';
const webPort = process.env.WEB_PORT ?? '3000';
const env = { ...process.env, NODE_ENV: 'production', API_PORT: apiPort };

const children = [
  { name: 'api', child: spawn(process.execPath, ['dist/main.js'], { cwd: api, env, stdio: ['ignore', 'pipe', 'pipe'] }) },
  {
    name: 'web',
    child: spawn(process.execPath, [join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', webPort], {
      cwd: web, env: { ...env, API_URL: `http://127.0.0.1:${apiPort}` }, stdio: ['ignore', 'pipe', 'pipe'],
    }),
  },
];

let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) child.kill();
  setTimeout(() => process.exit(code), 500);
};

for (const { name, child } of children) {
  const tag = `[${name}] `;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => process.stdout.write(String(d).replace(/^(?=.)/gm, tag)));
  // If either part stops, stop both: a half-running AIOS is worse than a stopped one.
  child.on('exit', (code) => {
    if (!stopping) console.error(`${tag}stopped (code ${code}). Stopping AIOS.`);
    stop(code ?? 1);
  });
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
console.log(`AIOS starting: web on http://localhost:${webPort} (share this address), API on 127.0.0.1:${apiPort} (this computer only).`);
