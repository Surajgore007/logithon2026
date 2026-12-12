import bcrypt from 'bcryptjs';
import { all, get, insert, newId, now, tx } from '../../db';
import { badRequest, forbidden, HttpError } from '../../lib/errors';
import { csvToObjects, toCsv } from '../../lib/csv';
import type { Actor } from '../../lib/actor';
import { createShipment, updateMilestone } from '../shipments/service';
import { updateTask } from '../tasks/service';
import {
  CARGO_TYPES,
  CATEGORY_IDS,
  MILESTONE_STATUSES,
  MODES,
  TASK_STATUSES,
  TRADE_LANES,
  type MilestoneStatus,
  type Mode,
  type TaskStatus,
} from '../../../../shared/constants';

/**
 * Controlled file imports for partners without APIs. Each import kind declares:
 *  - aliases: header variants we recognise (so exports from Tally / Excel / partner TMS map automatically)
 *  - required fields
 *  - a row handler that calls the same service functions as the UI and the REST API
 * Every row is processed independently; errors are reported per row and stored in the import log.
 */
type ImportKind = 'shipments' | 'milestones' | 'tasks' | 'providers';

interface ImportSpec {
  description: string;
  allowed: (a: Actor) => boolean;
  aliases: Record<string, string[]>;
  required: string[];
  example: Record<string, string>;
  handle: (actor: Actor, row: Record<string, string>) => string;
}

/** Accepts ISO dates, "YYYY-MM-DD HH:mm" and Indian-style DD/MM/YYYY (optionally with time). */
export function parseDate(v: string | undefined): string | null {
  if (!v) return null;
  const dmy = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2}))?$/);
  const d = dmy
    ? new Date(Date.UTC(+dmy[3], +dmy[2] - 1, +dmy[1], dmy[4] ? +dmy[4] - 5 : 0, dmy[5] ? +dmy[5] - 30 : 0)) // IST → UTC
    : new Date(v.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) throw badRequest(`Invalid date "${v}"`);
  return d.toISOString();
}

const num = (v: string | undefined) => {
  if (!v) return null;
  const n = Number(v.replace(/,/g, ''));
  if (Number.isNaN(n)) throw badRequest(`Invalid number "${v}"`);
  return n;
};

const oneOf = <T extends string>(v: string | undefined, allowed: readonly T[], field: string): T | undefined => {
  if (!v) return undefined;
  const norm = v.trim().toLowerCase().replace(/[\s-]+/g, '_') as T;
  if (!allowed.includes(norm)) throw badRequest(`${field} must be one of ${allowed.join(', ')}`);
  return norm;
};

const list = (v: string | undefined) => (v ? v.split(/[;|]/).map((x) => x.trim()).filter(Boolean) : []);

export const IMPORT_SPECS: Record<ImportKind, ImportSpec> = {
  shipments: {
    description: 'Bulk-create shipments from your ERP / order book export.',
    allowed: (a) => a.orgType === 'exporter',
    aliases: {
      title: ['shipment title', 'description', 'order description'],
      external_ref: ['order no', 'po number', 'invoice no', 'erp ref', 'reference'],
      mode: ['transport mode', 'shipment mode'],
      commodity: ['product', 'goods', 'item'],
      hs_code: ['hs', 'hsn', 'hsn code'],
      cargo_type: ['cargo category'],
      origin_city: ['origin', 'from city', 'factory city'],
      origin_port: ['pol', 'port of loading'],
      destination_port: ['pod', 'port of discharge'],
      destination_country: ['destination', 'to country', 'country'],
      consignee: ['buyer', 'customer'],
      gross_weight_kg: ['weight', 'gross weight', 'weight kg'],
      volume_cbm: ['cbm', 'volume'],
      packages: ['no of packages', 'cartons'],
      container_type: ['container', 'equipment'],
      container_count: ['containers', 'no of containers'],
      incoterm: ['incoterms', 'terms'],
      cargo_value: ['invoice value', 'value'],
      currency: ['ccy'],
      ready_date: ['cargo ready date', 'ready', 'crd'],
    },
    required: ['title', 'mode', 'destination_country'],
    example: {
      title: 'Cotton T-shirts for Hamburg buyer',
      external_ref: 'PO-4471',
      mode: 'sea',
      commodity: 'Knitted cotton T-shirts',
      hs_code: '610910',
      cargo_type: 'textiles',
      origin_city: 'Tiruppur',
      origin_port: 'INMAA',
      destination_port: 'DEHAM',
      destination_country: 'Germany',
      consignee: 'Nordic Apparel GmbH',
      gross_weight_kg: '8200',
      volume_cbm: '28',
      packages: '410',
      container_type: '40HC',
      container_count: '1',
      incoterm: 'FOB',
      cargo_value: '64000',
      currency: 'USD',
      ready_date: '20/12/2026',
    },
    handle(actor, r) {
      if (r.external_ref && get('SELECT 1 FROM shipments WHERE exporter_org_id = ? AND external_ref = ?', actor.orgId, r.external_ref)) {
        throw badRequest(`Shipment with reference ${r.external_ref} already exists`);
      }
      const s = createShipment(actor, {
        title: r.title,
        external_ref: r.external_ref || null,
        mode: oneOf(r.mode, MODES.map((m) => m.id), 'mode') as Mode,
        commodity: r.commodity || null,
        hs_code: r.hs_code || null,
        cargo_type: oneOf(r.cargo_type, CARGO_TYPES.map((c) => c.id), 'cargo_type') ?? 'general',
        origin_city: r.origin_city || null,
        origin_port: r.origin_port || null,
        destination_port: r.destination_port || null,
        destination_country: r.destination_country,
        consignee: r.consignee || null,
        gross_weight_kg: num(r.gross_weight_kg),
        volume_cbm: num(r.volume_cbm),
        packages: num(r.packages),
        container_type: r.container_type || null,
        container_count: num(r.container_count),
        incoterm: r.incoterm?.toUpperCase() || null,
        cargo_value: num(r.cargo_value),
        currency: r.currency?.toUpperCase() || 'USD',
        ready_date: parseDate(r.ready_date),
      });
      return `Created ${s.ref}`;
    },
  },
  milestones: {
    description: 'Update shipment milestones in bulk (e.g. daily export from a transporter or CHA system).',
    allowed: () => true,
    aliases: {
      shipment_ref: ['shipment', 'ref', 'job no', 'job number', 'booking ref', 'shipment id', 'order no'],
      milestone_code: ['milestone', 'event', 'event code', 'status code'],
      status: ['milestone status', 'state'],
      actual_at: ['actual', 'event time', 'event date', 'date', 'timestamp'],
      planned_at: ['planned', 'eta', 'estimated'],
      location: ['place', 'port', 'city'],
      note: ['remarks', 'comment', 'notes'],
    },
    required: ['shipment_ref', 'milestone_code'],
    example: {
      shipment_ref: 'SHP-2026-0001',
      milestone_code: 'GATE_IN',
      status: 'done',
      actual_at: '12/12/2026 14:30',
      planned_at: '',
      location: 'JNPT CFS',
      note: 'Container MSKU1234567 gated in',
    },
    handle(actor, r) {
      const status = oneOf(r.status, MILESTONE_STATUSES, 'status') as MilestoneStatus | undefined;
      const code = r.milestone_code.toUpperCase().replace(/[\s-]+/g, '_');
      updateMilestone(actor, r.shipment_ref, code, {
        status: status ?? 'done',
        actual_at: parseDate(r.actual_at) ?? undefined,
        planned_at: parseDate(r.planned_at) ?? undefined,
        location: r.location || undefined,
        note: r.note || undefined,
      });
      return `${r.shipment_ref} ${code} → ${status ?? 'done'}`;
    },
  },
  tasks: {
    description: 'Acknowledge or update the status of tasks assigned to you.',
    allowed: () => true,
    aliases: {
      task_id: ['task', 'id'],
      status: ['task status', 'state'],
      note: ['remarks', 'comment'],
      blocked_reason: ['reason', 'block reason'],
    },
    required: ['task_id', 'status'],
    example: { task_id: 'tsk_xxxxxxxx', status: 'acknowledged', note: 'Truck allotted', blocked_reason: '' },
    handle(actor, r) {
      const status = oneOf(r.status, TASK_STATUSES, 'status') as TaskStatus;
      updateTask(actor, r.task_id, { status, note: r.note || null, blocked_reason: r.blocked_reason || null });
      return `${r.task_id} → ${status}`;
    },
  },
  providers: {
    description: 'Admin: onboard logistics providers into the directory in bulk.',
    allowed: (a) => a.isAdmin,
    aliases: {
      name: ['company', 'company name', 'provider'],
      email: ['contact email'],
      phone: ['contact phone', 'mobile'],
      city: [],
      state: [],
      gstin: ['gst', 'gst no'],
      categories: ['services', 'category'],
      modes: [],
      trade_lanes: ['lanes'],
      cargo_types: ['cargo'],
      ports: [],
      certifications: ['certs'],
      description: ['about'],
    },
    required: ['name', 'email', 'city', 'categories'],
    example: {
      name: 'Coastal CHA Services',
      email: 'ops@coastalcha.example',
      phone: '+91 98200 00000',
      city: 'Navi Mumbai',
      state: 'Maharashtra',
      gstin: '27ABCDE1234F1Z5',
      categories: 'customs_broker',
      modes: 'sea;air',
      trade_lanes: 'europe;middle_east',
      cargo_types: 'general;hazardous',
      ports: 'INNSA',
      certifications: 'CHA License;AEO-T1',
      description: 'Customs clearance at JNPT',
    },
    handle(_actor, r) {
      if (get('SELECT 1 FROM users WHERE email = ?', r.email)) throw badRequest(`User ${r.email} already exists`);
      const categories = list(r.categories);
      const badCat = categories.filter((c) => !CATEGORY_IDS.includes(c as never));
      if (badCat.length) throw badRequest(`Unknown categories: ${badCat.join(', ')}`);
      const lanes = list(r.trade_lanes);
      if (lanes.some((l) => !TRADE_LANES.some((t) => t.id === l))) throw badRequest('Unknown trade lane');
      const orgId = newId('org');
      const ts = now();
      insert('organizations', {
        id: orgId,
        type: 'provider',
        name: r.name,
        email: r.email,
        phone: r.phone || null,
        city: r.city,
        state: r.state || null,
        gstin: r.gstin || null,
        description: r.description || null,
        verification_status: 'unverified',
        created_at: ts,
      });
      insert('provider_profiles', {
        org_id: orgId,
        categories,
        modes: list(r.modes),
        trade_lanes: lanes,
        cargo_types: list(r.cargo_types).length ? list(r.cargo_types) : ['general'],
        ports: list(r.ports),
        certifications: list(r.certifications),
      });
      // Placeholder login; the provider resets it on first sign-in (out of scope for the demo).
      insert('users', {
        id: newId('usr'),
        org_id: orgId,
        name: r.name,
        email: r.email.toLowerCase(),
        password_hash: bcrypt.hashSync(newId('pw'), 8),
        role: 'owner',
        created_at: ts,
      });
      return `Onboarded ${r.name}`;
    },
  },
};

export function importTemplate(kind: string) {
  const spec = IMPORT_SPECS[kind as ImportKind];
  if (!spec) throw badRequest('Unknown import kind');
  const cols = Object.keys(spec.aliases);
  return toCsv([cols, cols.map((c) => spec.example[c] ?? '')]);
}

export function listImportKinds(actor: Actor) {
  return (Object.entries(IMPORT_SPECS) as [ImportKind, ImportSpec][])
    .filter(([, s]) => s.allowed(actor))
    .map(([kind, s]) => ({
      kind,
      description: s.description,
      required: s.required,
      columns: Object.entries(s.aliases).map(([name, aliases]) => ({ name, aliases })),
    }));
}

export function runImport(actor: Actor, kind: string, fileName: string, text: string, opts: { dryRun?: boolean } = {}) {
  const spec = IMPORT_SPECS[kind as ImportKind];
  if (!spec) throw badRequest('Unknown import kind');
  if (!spec.allowed(actor)) throw forbidden('Your account cannot use this import');
  const { records, unmapped, headers } = csvToObjects(text, spec.aliases);
  const missingCols = spec.required.filter((c) => !headers.includes(c));
  if (missingCols.length) throw badRequest(`Missing required column(s): ${missingCols.join(', ')}`, { unmapped });
  if (records.length > 2000) throw badRequest('Maximum 2000 rows per import');

  const results: { row: number; ok: boolean; message: string }[] = [];
  const importActor: Actor = { ...actor, source: 'import' };
  for (const [i, rec] of records.entries()) {
    const rowNo = i + 2; // header is row 1
    const missing = spec.required.filter((c) => !rec[c]);
    if (missing.length) {
      results.push({ row: rowNo, ok: false, message: `Missing ${missing.join(', ')}` });
      continue;
    }
    try {
      if (opts.dryRun) {
        // Validate inside a transaction that is always rolled back.
        try {
          tx(() => {
            spec.handle(importActor, rec);
            throw new DryRunRollback();
          });
        } catch (e) {
          if (!(e instanceof DryRunRollback)) throw e;
        }
        results.push({ row: rowNo, ok: true, message: 'Valid' });
      } else {
        results.push({ row: rowNo, ok: true, message: tx(() => spec.handle(importActor, rec)) });
      }
    } catch (e) {
      results.push({ row: rowNo, ok: false, message: e instanceof HttpError ? e.message : (e as Error).message });
    }
  }
  const errors = results.filter((r) => !r.ok);
  const summary = {
    id: newId('imp'),
    kind,
    file_name: fileName,
    total_rows: results.length,
    ok_rows: results.length - errors.length,
    error_rows: errors.length,
    dry_run: !!opts.dryRun,
    unmapped_columns: unmapped,
    results,
  };
  if (!opts.dryRun) {
    insert('imports', {
      id: summary.id,
      org_id: actor.orgId,
      user_label: actor.label,
      kind,
      file_name: fileName,
      total_rows: summary.total_rows,
      ok_rows: summary.ok_rows,
      error_rows: summary.error_rows,
      errors,
      created_at: now(),
    });
  }
  return summary;
}

class DryRunRollback extends Error {}

export function listImports(actor: Actor) {
  return all('SELECT * FROM imports WHERE org_id = ? ORDER BY created_at DESC LIMIT 50', actor.orgId).map((i) => ({
    ...i,
    errors: JSON.parse(i.errors || '[]'),
  }));
}
