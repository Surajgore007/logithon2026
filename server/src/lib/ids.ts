import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db/client';

const ALPHABET = '0123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
export function newId(prefix: string, len = 14): string {
  const bytes = crypto.randomBytes(len);
  let id = '';
  for (let i = 0; i < len; i++) id += ALPHABET[bytes[i]! % ALPHABET.length];
  return `${prefix}_${id}`;
}

/** Atomic counter (row-locked upsert), used for human-readable references. */
export async function nextCounter(name: string): Promise<number> {
  const res = await db().execute<{ value: number }>(sql`
    INSERT INTO counters (name, value) VALUES (${name}, 1)
    ON CONFLICT (name) DO UPDATE SET value = counters.value + 1
    RETURNING value`);
  const rows = (res as unknown as { rows: { value: number }[] }).rows ?? (res as unknown as { value: number }[]);
  return Number(rows[0]!.value);
}

/** ShipID: SL-<yy>-<5 digits>, unique and stable – printed on documents and used by partners' systems. */
export async function nextShipmentRef(now = new Date()): Promise<string> {
  const yy = String(now.getUTCFullYear()).slice(2);
  const n = await nextCounter(`shipment-${yy}`);
  return `SL-${yy}-${String(n).padStart(5, '0')}`;
}

export async function nextRequestRef(now = new Date()): Promise<string> {
  const yy = String(now.getUTCFullYear()).slice(2);
  const n = await nextCounter(`request-${yy}`);
  return `RFQ-${yy}-${String(n).padStart(5, '0')}`;
}
