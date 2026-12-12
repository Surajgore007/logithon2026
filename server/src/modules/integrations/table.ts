import path from 'node:path';
import { badRequest } from '../../lib/errors';

/** Minimal RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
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
          // neutralise spreadsheet formula injection in exported cells
          const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
          return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\r\n');
}

export const normKey = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Read the first sheet of an .xlsx, or a .csv, into rows of trimmed strings. */
export async function readTable(buf: Buffer, filename: string): Promise<string[][]> {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.csv' || ext === '.txt') {
    if (buf.subarray(0, 4096).includes(0)) throw badRequest('This does not look like a text CSV file');
    return parseCsv(buf.toString('utf8')).map((r) => r.map((c) => c.trim()));
  }
  if (ext === '.xlsx') {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    const ws = wb.worksheets[0];
    if (!ws) throw badRequest('The workbook has no sheets');
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals: string[] = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const v = row.getCell(c).value as unknown;
        let s = '';
        if (v == null) s = '';
        else if (v instanceof Date) s = v.toISOString();
        else if (typeof v === 'object' && v && 'richText' in v) s = (v as { richText: { text: string }[] }).richText.map((t) => t.text).join('');
        else if (typeof v === 'object' && v && 'result' in v) s = String((v as { result: unknown }).result ?? '');
        else if (typeof v === 'object' && v && 'text' in v) s = String((v as { text: unknown }).text);
        else s = String(v);
        vals.push(s.trim());
      }
      if (vals.some(Boolean)) rows.push(vals);
    });
    return rows;
  }
  throw badRequest('Upload a .csv or .xlsx file');
}

/** Accepts ISO dates, YYYY-MM-DD HH:mm and Indian DD/MM/YYYY [HH:mm] (read as IST). */
export function parseDate(v: string | undefined | null): string | null {
  if (!v) return null;
  const dmy = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2}))?$/);
  let d: Date;
  if (dmy) d = new Date(Date.UTC(+dmy[3]!, +dmy[2]! - 1, +dmy[1]!, dmy[4] ? +dmy[4] : 0, dmy[5] ? +dmy[5] : 0) - 330 * 60_000);
  else if (/^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/.test(v)) d = new Date(new Date(v.replace(' ', 'T') + ':00Z').getTime() - 330 * 60_000);
  else d = new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest(`"${v}" is not a date – use DD/MM/YYYY or YYYY-MM-DD`);
  return d.toISOString();
}

export function parseNum(v: string | undefined | null, field: string): number | null {
  if (v == null || v === '') return null;
  const n = Number(v.replace(/[, ]/g, ''));
  if (!Number.isFinite(n)) throw badRequest(`${field}: "${v}" is not a number`);
  return n;
}
