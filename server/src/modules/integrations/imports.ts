import { and, desc, eq, or } from 'drizzle-orm';
import { CARGO_IDS, CONTAINER_TYPES, CURRENCIES, INCOTERM_IDS, INDIAN_PORTS, PLAN_TEMPLATES, shipmentCreateSchema, toMinor, type Mode } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { imports, milestones, shipments } from '../../db/schema';
import { asImport, type Actor } from '../../lib/actor';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import { newId } from '../../lib/ids';
import { publish } from '../../platform/events';
import { storage } from '../../platform/storage';
import { getAccess } from '../shipments/access';
import { updateMilestone } from '../shipments/milestones';
import { getShipmentByRef } from '../shipments/repository';
import { createShipment } from '../shipments/service';
import { normKey, parseDate, parseNum, readTable, toCsv } from './table';

/**
 * Controlled file imports for partners without APIs (assisted workflow):
 *   1. upload CSV/XLSX → headers are matched to Softlink fields by known aliases (Tally, Excel, TMS exports)
 *   2. the user reviews / changes the column mapping
 *   3. dry run: every row runs through the *real* services inside a transaction that is rolled back,
 *      so the preview shows exactly what would happen, including business-rule errors
 *   4. import: each row commits on its own; one bad row never blocks the others
 */
export type ImportKind = 'shipments' | 'milestones';

interface FieldSpec {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
  example: string;
}

interface Spec {
  description: string;
  allowed: (a: Actor) => boolean;
  fields: FieldSpec[];
  handle: (actor: Actor, row: Record<string, string>) => Promise<string>;
}

const pick = <T extends string>(v: string | undefined, allowed: readonly T[], field: string): T | undefined => {
  if (!v) return undefined;
  const norm = v.trim().toUpperCase();
  const hit = allowed.find((a) => a.toUpperCase() === norm || a.toUpperCase().replace(/_/g, ' ') === norm.replace(/[_-]/g, ' '));
  if (!hit) throw badRequest(`${field}: "${v}" is not one of ${allowed.join(', ')}`);
  return hit;
};

function modeOf(v: string, hasContainers: boolean): Mode {
  const s = v.toLowerCase().replace(/[^a-z]/g, '');
  if (s.includes('fcl')) return 'sea_fcl';
  if (s.includes('lcl')) return 'sea_lcl';
  if (s.startsWith('air')) return 'air';
  if (s.startsWith('road') || s.includes('truck')) return 'road';
  if (s.startsWith('sea') || s.includes('ocean')) return hasContainers ? 'sea_fcl' : 'sea_lcl';
  throw badRequest(`mode: "${v}" – use Sea FCL, Sea LCL, Air or Road`);
}

function portCode(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const t = v.trim();
  const byCode = INDIAN_PORTS.find((p) => p.code.toLowerCase() === t.toLowerCase());
  if (byCode) return byCode.code;
  const byName = INDIAN_PORTS.find((p) => p.name.toLowerCase().includes(t.toLowerCase()) || t.toLowerCase().includes(p.city.toLowerCase()));
  if (byName) return byName.code;
  throw badRequest(`origin_port: "${v}" is not a known Indian port – use a code like INNSA`);
}

const MILESTONE_ALIASES: Record<string, string[]> = {
  BOOKING_CONFIRMED: ['booking', 'booked', 'booking confirmed'],
  EMPTY_PICKED: ['empty pickup', 'empty picked', 'container picked'],
  STUFFED: ['stuffing', 'stuffed', 'factory stuffing'],
  CARGO_PICKED: ['pickup', 'picked up', 'cargo picked', 'collected'],
  SB_FILED: ['shipping bill', 'sb filed', 'sb'],
  SI_SUBMITTED: ['si', 'shipping instructions'],
  VGM_SUBMITTED: ['vgm'],
  GATE_IN: ['gate in', 'gated in', 'port gate in', 'cfs gate in', 'terminal in'],
  LEO_GRANTED: ['leo', 'let export order', 'let export'],
  LOADED: ['loaded', 'on board', 'loaded on vessel'],
  DEPARTED: ['departed', 'sailed', 'vessel sailed', 'flight departed', 'atd', 'dispatched'],
  ARRIVED: ['arrived', 'ata', 'reached destination'],
  DELIVERED: ['delivered', 'pod', 'proof of delivery'],
  BORDER_CROSSED: ['border crossed', 'crossed border'],
};

const SPECS: Record<ImportKind, Spec> = {
  shipments: {
    description: 'Create shipments from your ERP or order-book export. Re-importing the same PO/invoice number is skipped.',
    allowed: (a) => a.orgKind === 'exporter',
    fields: [
      { key: 'title', label: 'Title', required: true, aliases: ['shipment title', 'description', 'order description'], example: 'Cotton T-shirts – Hamburg' },
      { key: 'mode', label: 'Mode (Sea FCL / Sea LCL / Air / Road)', required: true, aliases: ['transport mode', 'shipment mode', 'mode of transport'], example: 'Sea FCL' },
      { key: 'incoterm', label: 'Incoterm', required: true, aliases: ['incoterms', 'terms', 'delivery terms'], example: 'FOB' },
      { key: 'buyer_name', label: 'Buyer', required: true, aliases: ['buyer', 'customer', 'consignee', 'party name'], example: 'Nordic Apparel GmbH' },
      { key: 'commodity', label: 'Commodity', required: true, aliases: ['product', 'goods', 'item', 'item name'], example: 'Knitted cotton T-shirts' },
      { key: 'hs_code', label: 'HS code', aliases: ['hs', 'hsn', 'hsn code', 'itc hs'], example: '61091000' },
      { key: 'cargo_type', label: 'Cargo type', aliases: ['cargo category'], example: 'textiles' },
      { key: 'origin_city', label: 'Origin city', required: true, aliases: ['origin', 'from city', 'factory city', 'place of receipt'], example: 'Tiruppur' },
      { key: 'origin_port', label: 'Port of loading', required: true, aliases: ['pol', 'port of loading', 'loading port'], example: 'INMAA' },
      { key: 'dest_country', label: 'Destination country', required: true, aliases: ['destination', 'to country', 'country', 'destination country'], example: 'Germany' },
      { key: 'dest_port', label: 'Port of discharge', aliases: ['pod', 'port of discharge', 'discharge port'], example: 'DEHAM Hamburg' },
      { key: 'packages', label: 'Packages', aliases: ['no of packages', 'cartons', 'pkgs', 'no of cartons'], example: '410' },
      { key: 'gross_weight_kg', label: 'Gross weight (kg)', aliases: ['weight', 'gross weight', 'gross wt', 'weight kg'], example: '8200' },
      { key: 'net_weight_kg', label: 'Net weight (kg)', aliases: ['net weight', 'net wt'], example: '7600' },
      { key: 'volume_cbm', label: 'Volume (CBM)', aliases: ['cbm', 'volume'], example: '28' },
      { key: 'container_type', label: 'Container type', aliases: ['container', 'equipment', 'container size'], example: '40HC' },
      { key: 'container_count', label: 'Containers', aliases: ['containers', 'no of containers', 'qty containers'], example: '1' },
      { key: 'invoice_value', label: 'Invoice value', aliases: ['value', 'invoice amount', 'fob value'], example: '64000' },
      { key: 'currency', label: 'Currency', aliases: ['ccy', 'invoice currency'], example: 'USD' },
      { key: 'po_number', label: 'PO number', aliases: ['po', 'po no', 'order no', 'purchase order'], example: 'PO-4471' },
      { key: 'invoice_no', label: 'Invoice number', aliases: ['invoice', 'inv no', 'invoice no'], example: 'EXP/26-27/118' },
      { key: 'cargo_ready_date', label: 'Cargo ready date', aliases: ['ready date', 'crd', 'cargo ready'], example: '20/12/2026' },
      { key: 'etd', label: 'ETD', aliases: ['departure', 'sailing date', 'etd date'], example: '28/12/2026' },
    ],
    async handle(actor, r) {
      const dup = [r.po_number, r.invoice_no].filter(Boolean) as string[];
      if (dup.length) {
        const [ex] = await db()
          .select({ ref: shipments.ref })
          .from(shipments)
          .where(and(eq(shipments.exporterOrgId, actor.orgId!), or(...dup.flatMap((d) => [eq(shipments.poNumber, d), eq(shipments.invoiceNo, d)]))));
        if (ex) return `Skipped – already imported as ${ex.ref}`;
      }
      const count = parseNum(r.container_count, 'container_count');
      const ctype = r.container_type ? pick(r.container_type, CONTAINER_TYPES, 'container_type') : undefined;
      const mode = modeOf(r.mode!, !!(ctype || count));
      const currency = r.currency ? pick(r.currency, CURRENCIES, 'currency') : undefined;
      const value = parseNum(r.invoice_value, 'invoice_value');
      const input = shipmentCreateSchema.safeParse({
        title: r.title,
        mode,
        incoterm: pick(r.incoterm, INCOTERM_IDS, 'incoterm'),
        buyerName: r.buyer_name,
        commodity: r.commodity,
        hsCode: r.hs_code?.replace(/\D/g, '') || null,
        cargoType: r.cargo_type ? pick(r.cargo_type.toLowerCase(), CARGO_IDS, 'cargo_type') : 'general',
        originCity: r.origin_city,
        originPort: portCode(r.origin_port),
        destCountry: r.dest_country,
        destPort: r.dest_port || null,
        packages: parseNum(r.packages, 'packages'),
        grossWeightKg: parseNum(r.gross_weight_kg, 'gross_weight_kg'),
        netWeightKg: parseNum(r.net_weight_kg, 'net_weight_kg'),
        volumeCbm: parseNum(r.volume_cbm, 'volume_cbm'),
        containers: mode === 'sea_fcl' ? [{ type: ctype ?? '20GP', count: count ?? 1 }] : [],
        invoiceValueMinor: value != null && currency ? toMinor(value, currency) : null,
        invoiceCurrency: currency ?? null,
        poNumber: r.po_number || null,
        invoiceNo: r.invoice_no || null,
        cargoReadyDate: parseDate(r.cargo_ready_date),
        etd: parseDate(r.etd),
      });
      if (!input.success) {
        const i = input.error.issues[0]!;
        throw badRequest(`${i.path.join('.') || 'row'}: ${i.message}`);
      }
      const s = await createShipment(actor, input.data);
      return `Created ${s.ref}`;
    },
  },
  milestones: {
    description: 'Update milestones in bulk from your TMS or tracking sheet. Rows for steps that are already done are skipped.',
    allowed: (a) => !!a.orgId,
    fields: [
      { key: 'shipment_ref', label: 'Shipment ID (SL-…)', required: true, aliases: ['shipid', 'ship id', 'shipment', 'shipment ref', 'job no', 'reference', 'ref'], example: 'SL-26-00001' },
      { key: 'milestone', label: 'Milestone', required: true, aliases: ['event', 'status event', 'activity', 'step'], example: 'Gate in' },
      { key: 'status', label: 'Status (done / in progress / blocked)', aliases: ['state'], example: 'done' },
      { key: 'occurred_at', label: 'Date/time (IST)', aliases: ['date', 'event date', 'event time', 'actual', 'actual date'], example: '22/12/2026 14:30' },
      { key: 'location', label: 'Location', aliases: ['place', 'port', 'city'], example: 'JNPT CFS' },
      { key: 'note', label: 'Note', aliases: ['remarks', 'comment', 'comments'], example: 'Gate-in slip 4471' },
    ],
    async handle(actor, r) {
      const s = await getShipmentByRef(r.shipment_ref!.trim().toUpperCase());
      if (!s) throw notFound(`Shipment ${r.shipment_ref}`);
      await getAccess(actor, s.id); // 404 for shipments this company is not on
      const ms = await db().select().from(milestones).where(eq(milestones.shipmentId, s.id));
      const key = normKey(r.milestone!);
      const code = ms.find((m) => normKey(m.code) === key || normKey(m.label) === key)?.code ?? Object.entries(MILESTONE_ALIASES).find(([, al]) => al.some((x) => normKey(x) === key))?.[0];
      const m = ms.find((x) => x.code === code);
      if (!m) throw badRequest(`"${r.milestone}" is not a step of ${s.ref} (${PLAN_TEMPLATES[s.mode as Mode].map((d) => d.label).join(', ')})`);
      const status = (r.status || 'done').toLowerCase().replace(/\s+/g, '_');
      if (!['done', 'in_progress', 'blocked'].includes(status)) throw badRequest('status must be done, in progress or blocked');
      if (m.status === status) return `Skipped – ${m.label} already ${status.replace('_', ' ')}`;
      await updateMilestone(actor, m.id, { status: status as 'done', actualAt: parseDate(r.occurred_at), location: r.location || null, note: r.note || null, reason: status === 'blocked' ? r.note || 'Reported via import' : null });
      return `${s.ref}: ${m.label} → ${status.replace('_', ' ')}`;
    },
  },
};

export function importSpecs(actor: Actor) {
  return (Object.keys(SPECS) as ImportKind[])
    .filter((k) => SPECS[k].allowed(actor))
    .map((k) => ({ kind: k, description: SPECS[k].description, fields: SPECS[k].fields.map(({ key, label, required, example }) => ({ key, label, required: !!required, example })) }));
}

export function importTemplate(kind: ImportKind) {
  const spec = SPECS[kind];
  if (!spec) throw notFound('Import type');
  return toCsv([spec.fields.map((f) => f.key), spec.fields.map((f) => f.example)]);
}

function suggestMapping(kind: ImportKind, headers: string[]) {
  const spec = SPECS[kind];
  const lookup = new Map<string, string>();
  for (const f of spec.fields) {
    lookup.set(normKey(f.key), f.key);
    lookup.set(normKey(f.label), f.key);
    for (const a of f.aliases) lookup.set(normKey(a), f.key);
  }
  const used = new Set<string>();
  const mapping: Record<string, string | null> = {};
  for (const h of headers) {
    const k = lookup.get(normKey(h)) ?? null;
    mapping[h] = k && !used.has(k) ? k : null;
    if (k) used.add(k);
  }
  return mapping;
}

export async function startImport(actor: Actor, kind: ImportKind, file: { buffer: Buffer; originalname: string }) {
  const spec = SPECS[kind];
  if (!spec) throw notFound('Import type');
  if (!spec.allowed(actor)) throw forbidden('Your company cannot import this kind of data');
  const rows = await readTable(file.buffer, file.originalname);
  if (rows.length < 2) throw badRequest('The file needs a header row and at least one data row');
  if (rows.length > 2001) throw badRequest('Import at most 2,000 rows at a time');
  const headers = rows[0]!.map((h, i) => h || `Column ${i + 1}`);
  const id = newId('imp');
  const key = `imports/${actor.orgId}/${id}-${file.originalname.replace(/[^\w.\-]+/g, '_')}`;
  await storage().put(key, file.buffer, 'application/octet-stream');
  const suggested = suggestMapping(kind, headers);
  await db().insert(imports).values({ id, orgId: actor.orgId!, kind, filename: file.originalname, storageKey: key, headers, suggestedMapping: suggested, totalRows: rows.length - 1, createdBy: actor.userId ?? 'api' });
  const missing = spec.fields.filter((f) => f.required && !Object.values(suggested).includes(f.key)).map((f) => f.label);
  return { importId: id, kind, headers, suggestedMapping: suggested, missingRequired: missing, totalRows: rows.length - 1, sample: rows.slice(1, 6), fields: importSpecs(actor).find((s) => s.kind === kind)!.fields };
}

class DryRunRollback extends Error {
  constructor(readonly message_: string) {
    super('dry run');
  }
}

export async function runImport(actor: Actor, input: { importId: string; mapping: Record<string, string | null>; dryRun: boolean }) {
  const [imp] = await db().select().from(imports).where(eq(imports.id, input.importId));
  if (!imp || imp.orgId !== actor.orgId) throw notFound('Import');
  if (imp.status === 'completed') throw new AppError(409, 'already_imported', 'This file was already imported – upload it again to re-run');
  const spec = SPECS[imp.kind as ImportKind];
  const targets = Object.values(input.mapping).filter(Boolean) as string[];
  if (new Set(targets).size !== targets.length) throw badRequest('Two columns are mapped to the same field');
  const missing = spec.fields.filter((f) => f.required && !targets.includes(f.key));
  if (missing.length) throw badRequest(`Map a column to: ${missing.map((f) => f.label).join(', ')}`);
  const rows = await readTable(await storage().get(imp.storageKey), imp.filename);
  const headers = rows[0]!.map((h, i) => h || `Column ${i + 1}`);
  const a = asImport(actor);
  const results: { row: number; ok: boolean; message: string }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const rec: Record<string, string> = {};
    headers.forEach((h, c) => {
      const k = input.mapping[h];
      if (k) rec[k] = (rows[i]![c] ?? '').trim();
    });
    const empty = spec.fields.filter((f) => f.required && !rec[f.key]).map((f) => f.key);
    if (empty.length) {
      results.push({ row: i + 1, ok: false, message: `Missing ${empty.join(', ')}` });
      continue;
    }
    try {
      if (input.dryRun) {
        // run the real services, then roll back: the preview equals the real outcome
        await tx(async () => {
          const msg = await spec.handle(a, rec);
          throw new DryRunRollback(msg);
        });
      } else {
        results.push({ row: i + 1, ok: true, message: await tx(() => spec.handle(a, rec)) });
      }
    } catch (err) {
      if (err instanceof DryRunRollback) results.push({ row: i + 1, ok: true, message: `Would: ${err.message_}` });
      else results.push({ row: i + 1, ok: false, message: err instanceof Error ? err.message : 'Failed' });
    }
  }
  const summary = { dryRun: input.dryRun, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results: results.slice(0, 2000) };
  await db().update(imports).set({ mapping: input.mapping, status: input.dryRun ? 'previewed' : 'completed', summary }).where(eq(imports.id, imp.id));
  if (!input.dryRun)
    await publish({ type: 'import.completed', actor: a, entity: 'import', entityId: imp.id, summary: `Imported ${imp.filename} (${imp.kind}): ${summary.ok} ok, ${summary.failed} failed` });
  return { importId: imp.id, ...summary };
}

export async function listImports(actor: Actor) {
  return db()
    .select({ id: imports.id, kind: imports.kind, filename: imports.filename, status: imports.status, totalRows: imports.totalRows, summary: imports.summary, createdAt: imports.createdAt })
    .from(imports)
    .where(eq(imports.orgId, actor.orgId!))
    .orderBy(desc(imports.createdAt))
    .limit(50);
}
