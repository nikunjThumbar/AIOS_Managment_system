import { createRequire } from 'node:module';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

/**
 * Read-only access to company data: SQL queries on a database and files in a folder.
 * Both are safe by construction: the database connection is opened read-only (and the SQL is checked),
 * and file paths cannot leave the chosen folder.
 */

export interface ResolvedSource {
  id: string;
  name: string;
  type: string;
  /** Database connection URL (postgres), already decrypted. */
  secret?: string | null;
  /** SQLite file or folder on the server. */
  path?: string | null;
}

export const MAX_ROWS = 100;
const MAX_CELL_CHARS = 500;
const MAX_FILE_BYTES = 200_000;
const MAX_FILE_CHARS = 12_000;
const BLOCKED_FILES =
  /(^|[\\/])(\.env[^\\/]*|id_rsa[^\\/]*|id_ed25519[^\\/]*|[^\\/]*\.(pem|key|pfx|p12|kdbx)|credentials[^\\/]*|\.npmrc|\.git-credentials)$/i;

const WRITE_WORDS =
  /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|replace|truncate|grant|revoke|copy|call|do|merge|lock|set)\b/i;

/** One read-only statement (SELECT, WITH or EXPLAIN); anything else is refused before it reaches the database. */
export function assertReadOnlySql(sql: string) {
  const text = sql.trim().replace(/;+\s*$/, '');
  if (!text) throw new Error('The query is empty');
  // Ignore words inside quoted strings, so WHERE status = 'delete' is fine.
  const bare = text
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
  if (bare.includes(';')) throw new Error('Only one statement is allowed');
  if (bare.includes('--') || bare.includes('/*'))
    throw new Error('Comments are not allowed in queries');
  if (!/^(select|with|explain)\b/i.test(bare))
    throw new Error('Only SELECT queries are allowed (read-only access)');
  const bad = WRITE_WORDS.exec(bare);
  if (bad)
    throw new Error(
      `The word "${bad[0]}" is not allowed: this source is read-only`,
    );
  return text;
}

const clip = (v: unknown) => {
  if (typeof v === 'string')
    return v.length > MAX_CELL_CHARS ? `${v.slice(0, MAX_CELL_CHARS)}…` : v;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return `[${v.length} bytes]`;
  if (v instanceof Date) return v.toISOString();
  return v;
};
const clipRow = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, clip(v)]));

export async function runQuery(source: ResolvedSource, sql: string) {
  const text = assertReadOnlySql(sql);
  if (source.type === 'sqlite') {
    if (!source.path) throw new Error('This source has no database file');
    const require = createRequire(import.meta.url);
    const Database =
      require('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(source.path, {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('query_only = ON');
      const rows: Record<string, unknown>[] = [];
      for (const row of db.prepare(text).iterate() as Iterable<
        Record<string, unknown>
      >) {
        if (rows.length >= MAX_ROWS)
          return {
            rows,
            truncated: true,
            note: `Showing the first ${MAX_ROWS} rows`,
          };
        rows.push(clipRow(row));
      }
      return { rows, truncated: false };
    } finally {
      db.close();
    }
  }
  if (source.type === 'postgres') {
    if (!source.secret) throw new Error('This source has no connection URL');
    const { Client } = await import('pg');
    const client = new Client({
      connectionString: source.secret,
      statement_timeout: 10_000,
      query_timeout: 15_000,
      connectionTimeoutMillis: 8_000,
    });
    await client.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const wrapped = /^explain\b/i.test(text)
        ? text
        : `SELECT * FROM (${text}) AS aios_q LIMIT ${MAX_ROWS + 1}`;
      const res = await client.query(wrapped);
      await client.query('ROLLBACK');
      const rows = (res.rows as Record<string, unknown>[])
        .slice(0, MAX_ROWS)
        .map(clipRow);
      return {
        rows,
        truncated: res.rows.length > MAX_ROWS,
        ...(res.rows.length > MAX_ROWS && {
          note: `Showing the first ${MAX_ROWS} rows`,
        }),
      };
    } finally {
      await client.end().catch(() => {});
    }
  }
  throw new Error(
    `"${source.name}" is a ${source.type} source, not a database`,
  );
}

/** Lists a folder or reads one text file inside the source's folder. */
export async function readFromFolder(
  source: ResolvedSource,
  relativePath: string,
) {
  if (source.type !== 'folder' || !source.path)
    throw new Error(`"${source.name}" is not a folder source`);
  const base = await realpath(source.path);
  // realpath resolves symlinks, so a link cannot lead out of the folder.
  const target = await realpath(resolve(base, relativePath || '.')).catch(
    () => {
      throw new Error('That path does not exist in this folder');
    },
  );
  if (target !== base && !target.startsWith(base + sep))
    throw new Error('That path is outside the allowed folder');
  const rel =
    target === base
      ? '.'
      : target
          .slice(base.length + 1)
          .split(sep)
          .join('/');
  const info = await stat(target);

  if (info.isDirectory()) {
    const entries = await readdir(target, { withFileTypes: true });
    const items = await Promise.all(
      entries
        .filter(
          (e) =>
            !BLOCKED_FILES.test(e.name) &&
            e.name !== '.git' &&
            e.name !== 'node_modules',
        )
        .slice(0, 200)
        .map(async (e) => ({
          name: e.name,
          type: e.isDirectory() ? 'folder' : 'file',
          size: e.isDirectory()
            ? undefined
            : (await stat(resolve(target, e.name))).size,
        })),
    );
    return { path: rel, type: 'folder', entries: items };
  }
  if (BLOCKED_FILES.test(target))
    throw new Error('That file may hold secrets and cannot be read');
  if (info.size > MAX_FILE_BYTES)
    throw new Error(
      `The file is too large (${Math.round(info.size / 1000)} KB, limit ${MAX_FILE_BYTES / 1000} KB)`,
    );
  const buf = await readFile(target);
  if (buf.subarray(0, 4096).includes(0))
    throw new Error(
      'That looks like a binary file; only text files can be read',
    );
  const text = buf.toString('utf8');
  return {
    path: rel,
    type: 'file',
    size: info.size,
    content: text.slice(0, MAX_FILE_CHARS),
    truncated: text.length > MAX_FILE_CHARS,
  };
}
