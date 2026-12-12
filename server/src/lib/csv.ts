/** Minimal RFC-4180 CSV parser/serialiser (quoted fields, escaped quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((r) =>
      r
        .map((v) => {
          const s = v === null || v === undefined ? '' : String(v);
          return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .join('\r\n');
}

const normKey = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Turn CSV rows into objects keyed by canonical field names. `aliases` maps canonical names to the
 * header variants partner systems commonly export (e.g. "Job No" / "Shipment Ref").
 */
export function csvToObjects(text: string, aliases: Record<string, string[]>) {
  const rows = parseCsv(text);
  if (!rows.length) return { headers: [] as string[], records: [] as Record<string, string>[], unmapped: [] as string[] };
  const lookup = new Map<string, string>();
  for (const [canonical, variants] of Object.entries(aliases)) {
    lookup.set(normKey(canonical), canonical);
    for (const v of variants) lookup.set(normKey(v), canonical);
  }
  const headers = rows[0].map((h) => lookup.get(normKey(h)) ?? '');
  const unmapped = rows[0].filter((_, i) => !headers[i]);
  const records = rows.slice(1).map((r) => {
    const o: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (h) o[h] = (r[i] ?? '').trim();
    });
    return o;
  });
  return { headers: headers.filter(Boolean), records, unmapped };
}
