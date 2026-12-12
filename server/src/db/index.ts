import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config';
import { SCHEMA, MIGRATIONS } from './schema';

export type Row = Record<string, any>;

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

export const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
db.exec(SCHEMA);
for (const m of MIGRATIONS) {
  const done = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get(m.id);
  if (!done) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(m.id, new Date().toISOString());
  }
}

const cache = new Map<string, StatementSync>();
function stmt(sql: string): StatementSync {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}

/** Normalise JS values into what node:sqlite accepts. Objects/arrays become JSON text. */
function norm(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    if (p instanceof Uint8Array) return p;
    if (typeof p === 'object') return JSON.stringify(p);
    return p as SQLInputValue;
  });
}

const plain = <T>(r: unknown): T => (r ? ({ ...(r as object) } as T) : (r as T));

export function all<T = Row>(sql: string, ...params: unknown[]): T[] {
  return stmt(sql).all(...norm(params)).map((r) => plain<T>(r));
}
export function get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
  return plain<T | undefined>(stmt(sql).get(...norm(params)));
}
export function run(sql: string, ...params: unknown[]) {
  return stmt(sql).run(...norm(params));
}
export function scalar<T = number>(sql: string, ...params: unknown[]): T {
  const r = stmt(sql).get(...norm(params)) as Row | undefined;
  return (r ? Object.values(r)[0] : null) as T;
}

/** Insert a row from an object. Keys must be trusted column names (never user input). */
export function insert(table: string, values: Row) {
  const keys = Object.keys(values).filter((k) => values[k] !== undefined);
  const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  return run(sql, ...keys.map((k) => values[k]));
}

/** Update a row by id from an object of trusted column names. Undefined values are skipped. */
export function updateById(table: string, id: string, values: Row, idColumn = 'id') {
  const keys = Object.keys(values).filter((k) => values[k] !== undefined);
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idColumn} = ?`, ...keys.map((k) => values[k]), id);
}

let txDepth = 0;
let afterCommitQueue: (() => void)[] = [];

/** Run fn atomically. Nested calls join the outer transaction. */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  let result: T;
  try {
    result = fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    afterCommitQueue = [];
    throw err;
  } finally {
    txDepth--;
  }
  const queue = afterCommitQueue;
  afterCommitQueue = [];
  for (const job of queue) {
    try {
      job();
    } catch (err) {
      console.error('[afterCommit]', err);
    }
  }
  return result;
}

/** Run side effects (notifications, websockets, webhooks) only once the surrounding transaction commits. */
export function afterCommit(fn: () => void) {
  if (txDepth > 0) afterCommitQueue.push(fn);
  else fn();
}

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** Next human-readable reference like SHP-2026-0007 for the given table/prefix. */
export function nextRef(table: 'shipments' | 'service_requests', prefix: string) {
  const year = new Date().getFullYear();
  const like = `${prefix}-${year}-%`;
  const last = scalar<string | null>(`SELECT ref FROM ${table} WHERE ref LIKE ? ORDER BY ref DESC LIMIT 1`, like);
  const n = last ? Number(last.split('-').pop()) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(4, '0')}`;
}
