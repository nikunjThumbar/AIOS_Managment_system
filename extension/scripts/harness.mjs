// Copies the built extension into a folder served by a web server, with Chrome's APIs replaced by dev/chrome-stub.js.
// Usage: node scripts/harness.mjs <outDir> <aiosBaseUrl> <token> [--disconnected]
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, baseUrl, token] = process.argv.slice(2);
if (!out || !baseUrl || !token) throw new Error('Usage: node scripts/harness.mjs <outDir> <baseUrl> <token> [--disconnected]');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync('dist', out, { recursive: true });
cpSync('dev/chrome-stub.js', join(out, 'chrome-stub.js'));
writeFileSync(join(out, 'harness-config.js'), `window.__AIOS_HARNESS = ${JSON.stringify({ baseUrl, token, connected: !process.argv.includes('--disconnected') })};\n`);
for (const f of readdirSync(out).filter((n) => n.endsWith('.html'))) {
  const html = readFileSync(join(out, f), 'utf8').replace('<script type="module"', '<script src="harness-config.js"></script><script src="chrome-stub.js"></script><script type="module"');
  writeFileSync(join(out, f), html);
}
console.log(`Harness ready in ${out}`);
