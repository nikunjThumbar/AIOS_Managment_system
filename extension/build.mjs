// Builds the extension into dist/. Usage: node build.mjs [--watch] [--zip]
import { build, context } from 'esbuild';
import { zipSync } from 'fflate';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const watch = process.argv.includes('--watch');
const zip = process.argv.includes('--zip');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;

const options = {
  entryPoints: { background: 'src/background.ts', sidepanel: 'src/sidepanel.ts', options: 'src/options.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  logLevel: 'info',
};

function copyStatic() {
  const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
  manifest.version = version;
  writeFileSync('dist/manifest.json', JSON.stringify(manifest, null, 2));
  for (const f of ['sidepanel.html', 'options.html', 'styles.css']) cpSync(`src/${f}`, `dist/${f}`);
  cpSync('icons', 'dist/icons', { recursive: true });
}

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  copyStatic();
  console.log('Watching… reload the extension in chrome://extensions after changes.');
} else {
  await build(options);
  copyStatic();
}

if (zip) {
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative('dist', p).replace(/\\/g, '/')] = new Uint8Array(readFileSync(p));
    }
  };
  walk('dist');
  mkdirSync('releases', { recursive: true });
  const out = `releases/aios-extension-v${version}.zip`;
  writeFileSync(out, zipSync(files, { level: 9 }));
  console.log(`Packaged ${Object.keys(files).length} files -> ${out} (${(statSync(out).size / 1024).toFixed(0)} KB)`);
}
