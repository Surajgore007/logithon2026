import type { ExtractedFields } from '../../platform/ai';

/**
 * Rule-based field extraction used when no AI key is configured (and as a fallback).
 * Works on the text layer of PDFs and on CSV/TXT. Scanned images have no text layer, so
 * nothing is extracted from them without AI – the UI says so instead of guessing.
 */
const num = (s: string | undefined) => (s ? Number(s.replace(/,/g, '')) : null);

function first(text: string, patterns: RegExp[]): RegExpMatchArray | null {
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return m;
  }
  return null;
}

export function extractWithRules(text: string): ExtractedFields {
  const t = text.replace(/\r/g, '');
  const gross = first(t, [/gross\s*(?:weight|wt\.?)\s*(?:\(kgs?\))?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)\s*(?:kgs?|kilograms?)?/i, /g\.?\s*w\.?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)\s*kgs?/i]);
  const net = first(t, [/net\s*(?:weight|wt\.?)\s*(?:\(kgs?\))?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)/i, /n\.?\s*w\.?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)\s*kgs?/i]);
  const pkgs = first(t, [/(?:total\s*)?(?:no\.?\s*of\s*)?(?:packages|pkgs|cartons|ctns|bales)\s*[:\-]?\s*([\d,]+)/i, /([\d,]+)\s*(?:packages|pkgs|cartons|ctns|bales)\b/i]);
  const hs = first(t, [/(?:hs|h\.s\.|itc\s*-?\s*hs)\s*(?:code|no\.?)?\s*[:\-]?\s*(\d{4}[\s.]?\d{2}(?:[\s.]?\d{2})?)(?!\d)/i]);
  const inv = first(t, [/invoice\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9\/\-]{3,30})/i]);
  const invDate = first(t, [/invoice\s*date\s*[:\-]?\s*([0-9]{1,2}[\/\-.][0-9]{1,2}[\/\-.][0-9]{2,4}|\d{4}-\d{2}-\d{2})/i]);
  const value = first(t, [/(?:total\s*(?:invoice\s*)?(?:value|amount)|grand\s*total|fob\s*value|cif\s*value)\s*(?:\(([A-Z]{3})\))?\s*[:\-]?\s*(?:([A-Z]{3})|[$€£₹])?\s*([\d,]+(?:\.\d{1,2})?)/i]);
  const currency = value?.[1] ?? value?.[2] ?? first(t, [/\b(USD|EUR|GBP|AED|INR|JPY|SGD)\b/])?.[1] ?? null;
  const consignee = first(t, [/consignee\s*[:\-]?\s*\n?\s*([^\n]{3,80})/i]);
  const container = first(t, [/\b([A-Z]{4}\d{7})\b/]);
  const blAwb = first(t, [/(?:b\/?l|bill of lading|awb|air\s*waybill)\s*(?:no\.?|number)?\s*[:\-]?\s*([A-Z0-9\-]{6,25})/i]);
  return {
    invoiceNo: inv?.[1] ?? null,
    invoiceDate: invDate?.[1] ?? null,
    invoiceValue: num(value?.[3]),
    currency: currency ? currency.toUpperCase() : null,
    grossWeightKg: num(gross?.[1]),
    netWeightKg: num(net?.[1]),
    packages: num(pkgs?.[1]),
    hsCode: hs?.[1]?.replace(/\D/g, '') ?? null,
    consignee: consignee?.[1]?.trim() ?? null,
    containerNo: container?.[1] ?? null,
    blOrAwbNo: blAwb?.[1] ?? null,
  };
}

export async function textOf(buf: Buffer, mime: string): Promise<string | null> {
  if (mime === 'application/pdf') {
    try {
      const { extractText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const { text } = await extractText(pdf, { mergePages: true });
      return (Array.isArray(text) ? text.join('\n') : text) || null;
    } catch {
      return null;
    }
  }
  if (mime.startsWith('text/')) return buf.toString('utf8');
  return null;
}

/** Fields compared across documents and the Master Shipment Profile. */
export interface MismatchSource {
  source: string;
  documentId?: string;
  fields: Partial<Record<'grossWeightKg' | 'netWeightKg' | 'packages' | 'invoiceValue' | 'currency' | 'hsCode', unknown>>;
}
export interface Mismatch {
  field: string;
  label: string;
  values: { source: string; documentId?: string; value: string }[];
}

const LABELS: Record<string, string> = { grossWeightKg: 'Gross weight', netWeightKg: 'Net weight', packages: 'Number of packages', invoiceValue: 'Invoice value', hsCode: 'HS code' };

/** Weights may differ by 0.5% (rounding); packages, value and HS heading (6 digits) must match exactly. */
export function findMismatches(sources: MismatchSource[]): Mismatch[] {
  const out: Mismatch[] = [];
  for (const field of ['grossWeightKg', 'netWeightKg', 'packages', 'invoiceValue', 'hsCode'] as const) {
    const vals = sources
      .map((s) => ({ source: s.source, documentId: s.documentId, raw: s.fields[field], currency: s.fields.currency }))
      .filter((v) => v.raw !== null && v.raw !== undefined && v.raw !== '');
    if (vals.length < 2) continue;
    let differs = false;
    if (field === 'hsCode') differs = new Set(vals.map((v) => String(v.raw).replace(/\D/g, '').slice(0, 6))).size > 1;
    else if (field === 'packages') differs = new Set(vals.map((v) => Number(v.raw))).size > 1;
    else if (field === 'invoiceValue') differs = new Set(vals.map((v) => `${v.currency ?? ''}:${Math.round(Number(v.raw))}`)).size > 1;
    else {
      const nums = vals.map((v) => Number(v.raw));
      const max = Math.max(...nums);
      const min = Math.min(...nums);
      differs = max > 0 && (max - min) / max > 0.005;
    }
    if (differs)
      out.push({
        field,
        label: LABELS[field]!,
        values: vals.map((v) => ({ source: v.source, documentId: v.documentId, value: field === 'invoiceValue' ? `${v.currency ?? ''} ${v.raw}`.trim() : String(v.raw) })),
      });
  }
  return out;
}
