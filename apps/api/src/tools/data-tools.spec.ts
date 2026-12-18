import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assertReadOnlySql,
  readFromFolder,
  runQuery,
  type ResolvedSource,
} from './data-tools.js';
import {
  checkPolicy,
  NO_POLICY,
  policyOf,
  riskOf,
  summarize,
} from './action-tools.js';

describe('assertReadOnlySql', () => {
  it('accepts one read-only statement', () => {
    expect(assertReadOnlySql('SELECT * FROM orders;')).toBe(
      'SELECT * FROM orders',
    );
    expect(assertReadOnlySql('WITH t AS (SELECT 1) SELECT * FROM t')).toContain(
      'WITH',
    );
    expect(
      assertReadOnlySql(
        "SELECT * FROM log WHERE status = 'delete' AND note = 'drop; table'",
      ),
    ).toContain('delete');
  });

  it.each([
    ['DELETE FROM orders', /Only SELECT/],
    ['SELECT 1; DROP TABLE orders', /Only one statement/],
    ['SELECT 1 -- hi', /Comments/],
    ['SELECT 1 /* x */', /Comments/],
    ['PRAGMA writable_schema = 1', /Only SELECT/],
    [
      'WITH x AS (DELETE FROM orders RETURNING *) SELECT * FROM x',
      /not allowed/,
    ],
    ['SELECT * INTO copy FROM orders; ', /not allowed|Only one/],
    ['', /empty/],
  ])('refuses %j', (sql, message) => {
    expect(() => assertReadOnlySql(sql)).toThrow(message);
  });
});

const dir = mkdtempSync(join(tmpdir(), 'aios-data-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('runQuery (SQLite)', () => {
  const file = join(dir, 'shop.db');
  const require = createRequire(import.meta.url);
  const Database = require('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(file);
  db.exec(
    'CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL, note TEXT)',
  );
  const insert = db.prepare('INSERT INTO orders (total, note) VALUES (?, ?)');
  for (let i = 0; i < 150; i++) insert.run(i, 'x'.repeat(i === 0 ? 900 : 5));
  db.close();
  const source: ResolvedSource = {
    id: '1',
    name: 'shop',
    type: 'sqlite',
    path: file,
  };

  it('returns rows, caps them at 100 and clips long values', async () => {
    const small = await runQuery(source, 'SELECT COUNT(*) AS n FROM orders');
    expect(small).toEqual({ rows: [{ n: 150 }], truncated: false });
    const big = await runQuery(source, 'SELECT * FROM orders ORDER BY id');
    expect(big.rows).toHaveLength(100);
    expect(big.truncated).toBe(true);
    expect(String(big.rows[0].note).length).toBeLessThan(600);
  });

  it('cannot change data even if the guard were bypassed', async () => {
    await expect(runQuery(source, 'DELETE FROM orders')).rejects.toThrow(
      /Only SELECT/,
    );
    // The connection itself is read-only too.
    const sneaky = new Database(file, { readonly: true });
    expect(() => sneaky.prepare('DELETE FROM orders').run()).toThrow(
      /readonly/i,
    );
    sneaky.close();
    expect(
      (await runQuery(source, 'SELECT COUNT(*) AS n FROM orders')).rows[0].n,
    ).toBe(150);
  });

  it('explains a missing file or wrong source type', async () => {
    await expect(
      runQuery({ ...source, path: join(dir, 'nope.db') }, 'SELECT 1'),
    ).rejects.toThrow();
    await expect(
      runQuery({ ...source, type: 'folder' }, 'SELECT 1'),
    ).rejects.toThrow(/not a database/);
  });
});

describe('readFromFolder', () => {
  const root = join(dir, 'docs');
  mkdirSync(join(root, 'sub'), { recursive: true });
  writeFileSync(join(root, 'notes.txt'), 'Pricing: 10 USD');
  writeFileSync(join(root, 'sub', 'deep.md'), '# deep');
  writeFileSync(join(root, '.env'), 'SECRET=1');
  writeFileSync(join(root, 'server.pem'), 'key');
  writeFileSync(join(root, 'image.bin'), Buffer.from([1, 2, 0, 3]));
  writeFileSync(join(dir, 'outside.txt'), 'outside the folder');
  const source: ResolvedSource = {
    id: '2',
    name: 'docs',
    type: 'folder',
    path: root,
  };

  it('lists the folder (hiding secret files) and reads text files', async () => {
    const list = (await readFromFolder(source, '.')) as {
      entries: { name: string }[];
    };
    expect(list.entries.map((e) => e.name).sort()).toEqual([
      'image.bin',
      'notes.txt',
      'sub',
    ]);
    expect(await readFromFolder(source, 'notes.txt')).toMatchObject({
      type: 'file',
      content: 'Pricing: 10 USD',
    });
    expect(await readFromFolder(source, 'sub/deep.md')).toMatchObject({
      path: 'sub/deep.md',
      content: '# deep',
    });
  });

  it('cannot leave the folder, read secrets or read binary files', async () => {
    await expect(readFromFolder(source, '../outside.txt')).rejects.toThrow(
      /outside/,
    );
    await expect(readFromFolder(source, '..')).rejects.toThrow(/outside/);
    await expect(readFromFolder(source, '.env')).rejects.toThrow(/secrets/);
    await expect(readFromFolder(source, 'server.pem')).rejects.toThrow(
      /secrets/,
    );
    await expect(readFromFolder(source, 'image.bin')).rejects.toThrow(/binary/);
    await expect(readFromFolder(source, 'missing.txt')).rejects.toThrow(
      /does not exist/,
    );
  });
});

describe('agent policy', () => {
  const policy = policyOf({
    allowedEmailDomains: ['Example.com'],
    allowedApiHosts: ['api.example.com'],
    approveAllActions: false,
  });

  it('limits email domains and API hosts (subdomains included)', () => {
    expect(() =>
      checkPolicy('send_email', { to: 'a@example.com' }, policy),
    ).not.toThrow();
    expect(() =>
      checkPolicy('send_email', { to: 'a@evil.org' }, policy),
    ).toThrow(/may only email/);
    expect(() =>
      checkPolicy('send_email', { to: 'a@evil.org' }, NO_POLICY),
    ).not.toThrow();
    expect(() =>
      checkPolicy(
        'http_request',
        { url: 'https://api.example.com/v1' },
        policy,
      ),
    ).not.toThrow();
    expect(() =>
      checkPolicy(
        'http_request',
        { url: 'https://eu.api.example.com/v1' },
        policy,
      ),
    ).not.toThrow();
    expect(() =>
      checkPolicy(
        'http_request',
        { url: 'https://evilapi.example.com.evil.org/' },
        policy,
      ),
    ).toThrow(/may only call/);
    expect(() =>
      checkPolicy(
        'http_request',
        { url: 'https://notapi.example.com/' },
        policy,
      ),
    ).toThrow(/may only call/);
  });

  it('raises the risk when the policy says approve everything', () => {
    expect(riskOf('database_query', {})).toBe('medium');
    expect(riskOf('database_query', {}, true)).toBe('high');
    expect(riskOf('http_request', { method: 'GET' }, true)).toBe('high');
    expect(riskOf('http_request', { method: 'POST' })).toBe('high');
    expect(riskOf('send_email', {})).toBe('high');
  });

  it('describes requests for the approver', () => {
    expect(
      summarize('database_query', { source: 'shop', sql: 'SELECT  1' }),
    ).toBe('Query shop: SELECT 1');
    expect(summarize('read_file', { source: 'docs', path: 'a/b.txt' })).toBe(
      'Read docs/a/b.txt',
    );
  });
});
