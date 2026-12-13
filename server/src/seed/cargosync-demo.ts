/**
 * CargoSync demo environment – one fictional MSME exporter with about a year of modest, realistic use.
 *
 * Design rules:
 *  - Every record is created through the same service functions the API uses (validation, state rules,
 *    events, notifications), never by inserting rows that the product could not have produced.
 *  - A simulated clock moves through the year, so timestamps read like real history. Services reject
 *    future dates against that clock, which keeps every timeline in order.
 *  - The whole seed runs in ONE database transaction: it either completes or leaves nothing behind.
 *  - Outbound delivery is suppressed for the duration: no email, OTP, SMS or webhook is sent and no
 *    outbox row is written. Invitation links are recorded as "shared manually".
 *  - Partner link redemption is recorded the way the OTP flow records it (timestamp + timeline event),
 *    but no partner session is created – nobody can use a seeded link. Use `npm run demo:links`
 *    to issue fresh links that go through the normal one-time-code flow.
 *  - Idempotent: the demo exporter's email is the marker. If it exists, nothing is created.
 *  - All names, emails (.invalid domain), phone numbers and references are fictional and marked DEMO
 *    where a reference could otherwise look official. No GSTIN / IEC is stored.
 */
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  forwarderBookingSchema, forwarderInviteSchema, forwarderMilestoneSchema, handoverSchema, registerSchema, trackingSettingsSchema, transportInviteSchema,
  transportIssueSchema, transportMilestoneSchema, transportScheduleSchema, vehicleSchema, warehouseHandoverSchema, custodyInitiateSchema, custodyDecisionSchema, warehouseInviteSchema, warehouseMilestoneSchema,
  crShipmentFields, type CrShipmentFields,
} from '@softlink/shared';
import { config } from '../config';
import { db, tx } from '../db/client';
import {
  brokerAssignments, brokerInvitations, forwarderAssignments, forwarderInvitations, notifications, organizations, transportAssignments, transportInvitations,
  transportVehicles, users, warehouseAssignments, warehouseInvitations,
} from '../db/schema';
import { register } from '../modules/auth/service';
import { recordEvent, type ForwarderPrincipal, type Principal, type TransporterPrincipal, type WarehousePrincipal } from '../modules/controlroom/context';
import * as custody from '../modules/controlroom/custody';
import * as fw from '../modules/controlroom/forwarder';
import * as svc from '../modules/controlroom/service';
import { createTrackingLink } from '../modules/controlroom/tracking';
import * as tr from '../modules/controlroom/transport';
import * as wh from '../modules/controlroom/warehouse';
import { withOutboundSuppressed } from '../platform/channels';
import { makePdf } from './pdf';

export const DEMO_EXPORTER_EMAIL = 'imran.siddiqui@ramganga-demo.invalid';
export const DEMO_ORG_NAME = 'Ramganga Metal Crafts';
/** Demo password – override with DEMO_PASSWORD. Demo logins are refused whenever DEMO_ENABLED is false (default in production). */
export const demoPassword = () => process.env.DEMO_PASSWORD || 'Ramganga@Demo2026';

type Exporter = Extract<Principal, { type: 'exporter' }>;
type Broker = Extract<Principal, { type: 'broker' }>;

// ═════════════════════════════ simulated clock ═════════════════════════════
const RealDate = Date;
let fakeNow: number | null = null;
function readClock() {
  // Each read moves the clock by 1 ms so events written in one step keep their order.
  if (fakeNow === null) return RealDate.now();
  fakeNow += 1;
  return fakeNow;
}
class SimDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(readClock());
    else super(...(args as [number]));
  }
  static override now() {
    return readClock();
  }
}
Object.defineProperty(SimDate, Symbol.hasInstance, { value: (x: unknown) => x instanceof RealDate });

async function withSimulatedClock<T>(fn: () => Promise<T>): Promise<T> {
  globalThis.Date = SimDate as unknown as DateConstructor;
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
    fakeNow = null;
  }
}
/** Set the clock to a moment given as an IST date-time ("2026-02-09 10:15"). */
function at(ist: string) {
  fakeNow = RealDate.parse(`${ist.replace(' ', 'T')}:00+05:30`);
}
const realToday = () => new RealDate(RealDate.now() + 330 * 60_000).toISOString().slice(0, 10);

// ═════════════════════════════ fictional partners ═════════════════════════════
const PARTNERS = {
  brokerDadri: { businessName: 'Yamuna Customs Clearing Agency', licenceNo: 'DEMO-CB-0417', contactName: 'Rakesh Bansal', email: 'rakesh.bansal@yamuna-customs-demo.invalid', mobile: '+91 00000 10417', station: 'ICD Dadri (Greater Noida)' },
  brokerDelhiAir: { businessName: 'Aerocity Clearing Services', licenceNo: 'DEMO-CB-0932', contactName: 'Farida Khan', email: 'farida.khan@aerocity-clearing-demo.invalid', mobile: '+91 00000 10932', station: 'Air Cargo Complex, IGI Airport, New Delhi' },
  truckMain: { businessName: 'Sharma Roadlines', contactName: 'Vikram Sharma', email: 'dispatch@sharma-roadlines-demo.invalid', mobile: '+91 00000 20101' },
  truckAlt: { businessName: 'Ganga Freight Carriers', contactName: 'Harpreet Gill', email: 'ops@ganga-freight-demo.invalid', mobile: '+91 00000 20202' },
  cfs: { facilityName: 'Hinterland CFS, Dadri', contactName: 'Sunil Yadav', email: 'cfs.ops@hinterland-cfs-demo.invalid', mobile: '+91 00000 30303', facilityAddress: 'Plot 14, ICD approach road, Dadri, Gautam Buddh Nagar, Uttar Pradesh' },
  seaFwd: { companyName: 'Bluewake Logistics', contactName: 'Neha Kapoor', email: 'neha.kapoor@bluewake-demo.invalid', mobile: '+91 00000 40404', carrierName: 'Arabian Sea Container Line' },
  airFwd: { companyName: 'SkyPort Cargo Agents', contactName: 'Aditya Rao', email: 'aditya.rao@skyport-cargo-demo.invalid', mobile: '+91 00000 50505', carrierName: 'Gulfwing Airways' },
};
const FACTORY = 'Ramganga Metal Crafts, Plot B-22, Udyog Kendra, Pakbara Road, Moradabad, Uttar Pradesh 244001';
const TO_ICD = 'ICD Dadri (Greater Noida), Uttar Pradesh';
const TO_CFS = PARTNERS.cfs.facilityAddress;
const TO_DEL = 'Air Cargo Complex (Export), IGI Airport, New Delhi';

// ═════════════════════════════ shipment plans ═════════════════════════════
type Outcome = 'completed' | 'in_transit' | 'arrived' | 'processing' | 'new' | 'draft';
interface Plan {
  created: string; // IST date-time
  outcome: Outcome;
  fields: CrShipmentFields;
  truck: 'main' | 'alt';
  cfs: boolean; // cargo goes through the CFS (LCL consolidation / CFS stuffing) – otherwise factory-stuffed or air
  transitDays: number;
  buyer: string;
  tracking?: boolean;
  variant?: 'doc_correction' | 'rollover' | 'handover_dispute' | 'customs_query' | 'breakdown';
  chat?: boolean;
}

type FieldsIn = z.input<typeof crShipmentFields>;
const sea = (o: FieldsIn): CrShipmentFields => crShipmentFields.parse({
  mode: 'sea', originCountry: 'India', dispatchPlace: 'Moradabad, Uttar Pradesh', loadingPort: 'Mundra (via ICD Dadri)', goodsOriginCountry: 'India', currency: 'USD', packageType: 'Cartons',
  quantityUnit: 'pcs', incoterm: 'FOB', incotermPlace: 'Mundra', ...o,
} satisfies FieldsIn);
const air = (o: FieldsIn): CrShipmentFields => crShipmentFields.parse({
  mode: 'air', originCountry: 'India', dispatchPlace: 'Moradabad, Uttar Pradesh', loadingPort: 'Delhi (DEL) Air Cargo', goodsOriginCountry: 'India', currency: 'USD', packageType: 'Cartons',
  quantityUnit: 'pcs', incoterm: 'FCA', incotermPlace: 'Delhi Air Cargo Complex', ...o,
} satisfies FieldsIn);

const PLANS: Plan[] = [
  { created: '2025-12-16 11:20', outcome: 'completed', truck: 'main', cfs: true, transitDays: 6, buyer: 'Al Noor Home Décor LLC', chat: true,
    fields: sea({ poRef: 'ANH-PO-2291', destCountry: 'United Arab Emirates', destPort: 'Jebel Ali', goodsDescription: 'Hand-engraved brass decorative bowls and candle stands', hsCode: '830629', quantity: 1800, packages: 300, grossWeightKg: 4380, netWeightKg: 3950, volumeCbm: 26.5, valueMinor: 1_684_000, invoiceNo: 'RMC/EXP/25-26/031', invoiceDate: '2025-12-15', cargoReadyDate: '2025-12-22' }) },
  { created: '2026-01-21 15:05', outcome: 'completed', truck: 'alt', cfs: false, transitDays: 1, buyer: 'Hauswerk Interiors GmbH',
    fields: air({ poRef: 'HW-SMP-0114', destCountry: 'Germany', destPort: 'Frankfurt (FRA)', goodsDescription: 'Sample set – brass lanterns and copper planters for buyer approval', hsCode: '940550', quantity: 24, packages: 3, grossWeightKg: 38, netWeightKg: 31, valueMinor: 64_000, currency: 'EUR', invoiceNo: 'RMC/EXP/25-26/036', invoiceDate: '2026-01-21', cargoReadyDate: '2026-01-23' }) },
  { created: '2026-02-09 10:15', outcome: 'completed', truck: 'main', cfs: true, transitDays: 31, buyer: 'Harbor & Hearth Trading Inc.', variant: 'doc_correction',
    fields: sea({ poRef: 'HH-4471', destCountry: 'United States', destPort: 'New York', goodsDescription: 'Copper bar ware – hammered mugs, jiggers and ice buckets', hsCode: '741810', quantity: 1150, packages: 96, grossWeightKg: 1160, netWeightKg: 1020, volumeCbm: 7.8, valueMinor: 1_212_500, invoiceNo: 'RMC/EXP/25-26/041', invoiceDate: '2026-02-07', cargoReadyDate: '2026-02-14' }) },
  { created: '2026-02-26 12:40', outcome: 'completed', truck: 'main', cfs: false, transitDays: 24, buyer: 'Van Dijk Wonen B.V.', variant: 'rollover',
    fields: sea({ poRef: 'VDW-26-017', destCountry: 'Netherlands', destPort: 'Rotterdam', goodsDescription: 'Brass and aluminium planters, assorted sizes', hsCode: '830629', quantity: 2400, packages: 410, grossWeightKg: 6120, netWeightKg: 5480, volumeCbm: 31.2, valueMinor: 2_146_000, currency: 'EUR', incoterm: 'CIF', incotermPlace: 'Rotterdam', invoiceNo: 'RMC/EXP/25-26/044', invoiceDate: '2026-02-25', cargoReadyDate: '2026-03-04' }) },
  { created: '2026-04-13 09:50', outcome: 'completed', truck: 'main', cfs: true, transitDays: 6, buyer: 'Al Noor Home Décor LLC', variant: 'handover_dispute',
    fields: sea({ poRef: 'ANH-PO-2378', destCountry: 'United Arab Emirates', destPort: 'Jebel Ali', goodsDescription: 'Brass decorative bowls, urlis and tealight holders', hsCode: '830629', quantity: 2520, packages: 420, grossWeightKg: 6310, netWeightKg: 5720, volumeCbm: 29.4, valueMinor: 2_318_000, invoiceNo: 'RMC/EXP/26-27/002', invoiceDate: '2026-04-11', cargoReadyDate: '2026-04-18' }) },
  { created: '2026-05-05 16:30', outcome: 'completed', truck: 'alt', cfs: false, transitDays: 1, buyer: 'Kensington Living Ltd',
    fields: air({ poRef: 'KL-PO-8830', destCountry: 'United Kingdom', destPort: 'London Heathrow (LHR)', goodsDescription: 'Copper serving bowls and trays (urgent replenishment)', hsCode: '741810', quantity: 360, packages: 14, grossWeightKg: 212, netWeightKg: 188, valueMinor: 518_000, currency: 'GBP', invoiceNo: 'RMC/EXP/26-27/009', invoiceDate: '2026-05-05', cargoReadyDate: '2026-05-07' }) },
  { created: '2026-07-01 11:00', outcome: 'completed', truck: 'main', cfs: false, transitDays: 25, buyer: 'Kensington Living Ltd', variant: 'customs_query',
    fields: sea({ poRef: 'KL-PO-8912', destCountry: 'United Kingdom', destPort: 'Felixstowe', goodsDescription: 'Brass wall décor panels and mirror frames', hsCode: '830629', quantity: 1320, packages: 330, grossWeightKg: 5040, netWeightKg: 4610, volumeCbm: 28.1, valueMinor: 2_412_000, currency: 'GBP', invoiceNo: 'RMC/EXP/26-27/017', invoiceDate: '2026-06-30', cargoReadyDate: '2026-07-07' }) },
  { created: '2026-07-20 10:35', outcome: 'completed', truck: 'main', cfs: true, transitDays: 6, buyer: 'Al Noor Home Décor LLC', variant: 'breakdown',
    fields: sea({ poRef: 'ANH-PO-2455', destCountry: 'United Arab Emirates', destPort: 'Jebel Ali', goodsDescription: 'Copper water bottles and tumblers', hsCode: '741810', quantity: 3000, packages: 125, grossWeightKg: 1480, netWeightKg: 1310, volumeCbm: 9.6, valueMinor: 1_050_000, invoiceNo: 'RMC/EXP/26-27/021', invoiceDate: '2026-07-18', cargoReadyDate: '2026-07-25' }) },
  { created: '2026-09-02 12:10', outcome: 'completed', truck: 'main', cfs: false, transitDays: 26, buyer: 'Hauswerk Interiors GmbH',
    fields: sea({ poRef: 'HW-PO-0187', destCountry: 'Germany', destPort: 'Hamburg', goodsDescription: 'Brass lanterns and candle holders for the winter season', hsCode: '940550', quantity: 1900, packages: 380, grossWeightKg: 5560, netWeightKg: 4980, volumeCbm: 30.6, valueMinor: 2_655_000, currency: 'EUR', invoiceNo: 'RMC/EXP/26-27/030', invoiceDate: '2026-09-01', cargoReadyDate: '2026-09-09' }) },
  { created: '2026-11-05 11:45', outcome: 'in_transit', truck: 'main', cfs: false, transitDays: 33, buyer: 'Harbor & Hearth Trading Inc.', tracking: true, chat: true,
    fields: sea({ poRef: 'HH-4602', destCountry: 'United States', destPort: 'New York', goodsDescription: 'Copper bar ware and serving trays – holiday programme', hsCode: '741810', quantity: 2760, packages: 345, grossWeightKg: 4870, netWeightKg: 4310, volumeCbm: 27.9, valueMinor: 3_104_000, invoiceNo: 'RMC/EXP/26-27/038', invoiceDate: '2026-11-04', cargoReadyDate: '2026-11-09' }) },
  { created: '2026-12-08 10:20', outcome: 'arrived', truck: 'alt', cfs: false, transitDays: 1, buyer: 'Al Noor Home Décor LLC', tracking: true,
    fields: air({ poRef: 'ANH-PO-2510', destCountry: 'United Arab Emirates', destPort: 'Dubai (DXB)', goodsDescription: 'Brass gift sets for a hotel opening (urgent)', hsCode: '830629', quantity: 480, packages: 20, grossWeightKg: 286, netWeightKg: 251, valueMinor: 742_000, invoiceNo: 'RMC/EXP/26-27/046', invoiceDate: '2026-12-07', cargoReadyDate: '2026-12-10' }) },
  { created: '2026-12-02 14:00', outcome: 'processing', truck: 'main', cfs: true, transitDays: 22, buyer: 'Southern Cross Homewares Pty Ltd', tracking: true, chat: true,
    fields: sea({ poRef: 'SCH-PO-3318', destCountry: 'Australia', destPort: 'Sydney (Port Botany)', goodsDescription: 'Aluminium and brass planters with copper finish', hsCode: '830629', quantity: 2100, packages: 350, grossWeightKg: 5230, netWeightKg: 4720, volumeCbm: 29.8, valueMinor: 2_286_000, invoiceNo: 'RMC/EXP/26-27/044', invoiceDate: '2026-12-01', cargoReadyDate: '2026-12-06' }) },
  { created: '2026-12-09 11:30', outcome: 'new', truck: 'main', cfs: false, transitDays: 25, buyer: 'Kensington Living Ltd',
    fields: sea({ poRef: 'KL-PO-9104', destCountry: 'United Kingdom', destPort: 'Felixstowe', goodsDescription: 'Copper and brass table lamps (non-electrical bases) and trays', hsCode: null, hsNeedsConfirmation: true, quantity: 1480, packages: 296, grossWeightKg: 4410, netWeightKg: 3990, volumeCbm: 25.7, valueMinor: 2_078_000, currency: 'GBP', invoiceNo: 'RMC/EXP/26-27/047', invoiceDate: '2026-12-08', cargoReadyDate: '2026-12-18' }) },
  { created: '2026-12-12 17:10', outcome: 'draft', truck: 'main', cfs: false, transitDays: 24, buyer: 'Van Dijk Wonen B.V.',
    fields: sea({ poRef: 'VDW-26-061', destCountry: 'Netherlands', destPort: 'Rotterdam', goodsDescription: 'Brass planters – spring collection (quantities to be confirmed)', incoterm: 'CIF', incotermPlace: 'Rotterdam', currency: 'EUR' }) },
];

// ═════════════════════════════ helpers ═════════════════════════════
/** The scenario is written as if "today" were ANCHOR; every date is moved by the same number of days so it ends on the real today. */
const ANCHOR = '2026-12-13';
let offsetDays = 0;
/** Adds days to an IST date-time string, keeping the given time of day. */
function plus(base: string, days: number, time?: string) {
  const d = new RealDate(RealDate.parse(`${base.slice(0, 10)}T00:00:00Z`) + (days + offsetDays) * 86400_000).toISOString().slice(0, 10);
  return `${d} ${time ?? base.slice(11, 16)}`;
}
const dateOf = (istDateTime: string) => istDateTime.slice(0, 10);
const isoAt = (ist: string) => new RealDate(RealDate.parse(`${ist.replace(' ', 'T')}:00+05:30`)).toISOString();

function pdf(title: string, lines: string[]) {
  return makePdf(`${title} – DEMO DOCUMENT`, [...lines, '', 'SAMPLE DATA FOR THE CARGOSYNC DEMO ENVIRONMENT. NOT A REAL TRADE DOCUMENT.']);
}
const file = (name: string, title: string, lines: string[]) => {
  const buffer = pdf(title, lines);
  return { buffer, originalname: name, size: buffer.length };
};

const brokerP = (a: typeof brokerAssignments.$inferSelect): Broker => ({ type: 'broker', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: 'demo-seed', name: a.contactName, businessName: a.businessName, email: a.email });
const truckP = (a: typeof transportAssignments.$inferSelect): TransporterPrincipal => ({ type: 'transporter', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: 'demo-seed', name: a.contactName, orgName: a.businessName, email: a.email });
const cfsP = (a: typeof warehouseAssignments.$inferSelect): WarehousePrincipal => ({ type: 'warehouse', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: 'demo-seed', name: a.contactName, orgName: a.facilityName, email: a.email });
const fwdP = (a: typeof forwarderAssignments.$inferSelect): ForwarderPrincipal => ({ type: 'forwarder', assignmentId: a.id, shipmentId: a.shipmentId, sessionId: 'demo-seed', name: a.contactName, orgName: a.companyName, email: a.email });

/** Records the partner opening the link and confirming the emailed code – as the OTP flow does – without creating a usable session. */
async function redeemBroker(a: typeof brokerAssignments.$inferSelect) {
  await db().update(brokerInvitations).set({ firstOpenedAt: new Date(), acceptedAt: new Date() }).where(eq(brokerInvitations.assignmentId, a.id));
  await recordEvent(brokerP(a), { shipmentId: a.shipmentId, eventType: 'invitation.accepted', summary: `Customs Broker accepted the invitation (${a.businessName})`, source: 'broker_reported' });
}
async function redeemTruck(id: string) {
  await db().update(transportInvitations).set({ firstOpenedAt: new Date(), redeemedAt: new Date() }).where(eq(transportInvitations.assignmentId, id));
  const [a] = await db().update(transportAssignments).set({ status: 'awaiting_response', updatedAt: new Date() }).where(eq(transportAssignments.id, id)).returning();
  await recordEvent(truckP(a!), { shipmentId: a!.shipmentId, eventType: 'transport.invitation_redeemed', summary: `Transporter opened the link and verified their email (${a!.businessName})`, source: 'transporter_reported', newValue: { assignmentId: a!.id } });
  return a!;
}
async function redeemCfs(id: string) {
  await db().update(warehouseInvitations).set({ firstOpenedAt: new Date(), firstAcceptedAt: new Date() }).where(eq(warehouseInvitations.assignmentId, id));
  const [a] = await db().update(warehouseAssignments).set({ status: 'awaiting_response', updatedAt: new Date() }).where(eq(warehouseAssignments.id, id)).returning();
  await recordEvent(cfsP(a!), { shipmentId: a!.shipmentId, eventType: 'warehouse.invitation_redeemed', summary: `Warehouse / CFS opened the link and verified their email (${a!.facilityName})`, source: 'warehouse_reported', newValue: { assignmentId: a!.id } });
  return a!;
}
async function redeemFwd(id: string) {
  await db().update(forwarderInvitations).set({ firstOpenedAt: new Date(), firstAcceptedAt: new Date() }).where(eq(forwarderInvitations.assignmentId, id));
  const [a] = await db().update(forwarderAssignments).set({ status: 'awaiting_response', updatedAt: new Date() }).where(eq(forwarderAssignments.id, id)).returning();
  await recordEvent(fwdP(a!), { shipmentId: a!.shipmentId, eventType: 'forwarder.invitation_redeemed', summary: `Forwarder / Carrier opened the link and verified their email (${a!.companyName})`, source: 'forwarder_reported', newValue: { assignmentId: a!.id } });
  return a!;
}

let sbSeq = 4_210_337;
let bkSeq = 70_418;

// ═════════════════════════════ one shipment ═════════════════════════════
async function runShipment(ex: Exporter, plan: Plan, index: number) {
  const f: CrShipmentFields = { ...plan.fields, invoiceDate: plan.fields.invoiceDate ? dateOf(plus(plan.fields.invoiceDate, 0, '00:00')) : null, cargoReadyDate: plan.fields.cargoReadyDate ? dateOf(plus(plan.fields.cargoReadyDate, 0, '00:00')) : null };
  const isAir = f.mode === 'air';
  const D = (days: number, time: string) => plus(plan.created, days, time);
  let shift = 0; // days added by delays (rollover, query, breakdown)
  const S = (days: number, time: string) => D(days + shift, time);
  const stop = (o: Outcome[]) => o.includes(plan.outcome);

  // ── creation ──
  at(plus(plan.created, 0));
  const draft = await svc.createDraft(ex, f);
  if (plan.outcome === 'draft') return { id: draft.id, ref: draft.ref };
  const ci = await svc.uploadDocument(ex, draft.id, file(`Invoice_${f.invoiceNo!.replace(/\//g, '-')}.pdf`, 'Commercial Invoice', [`Invoice ${f.invoiceNo} dated ${f.invoiceDate}`, `Exporter: ${DEMO_ORG_NAME}, Moradabad`, `Buyer: ${plan.buyer}`, `Goods: ${f.goodsDescription}`, `HS ${f.hsCode ?? 'to be confirmed by broker'}`, `Value: ${f.currency} ${(f.valueMinor! / 100).toFixed(2)}`, `Incoterm: ${f.incoterm} ${f.incotermPlace}`]), { docType: 'commercial_invoice', sharedWithBroker: true });
  const pl = await svc.uploadDocument(ex, draft.id, file(`PackingList_${f.invoiceNo!.replace(/\//g, '-')}.pdf`, 'Packing List', [`Against invoice ${f.invoiceNo}`, `${f.packages} ${f.packageType}, ${f.quantity} ${f.quantityUnit}`, `Gross ${plan.variant === 'doc_correction' ? 1240 : f.grossWeightKg} kg, net ${f.netWeightKg} kg`, f.volumeCbm ? `Volume ${f.volumeCbm} cbm` : 'Volume: n/a']), { docType: 'packing_list', sharedWithBroker: true });
  await svc.activateShipment(ex, draft.id);
  const sid = draft.id;
  const ref = draft.ref;

  // ── Customs Broker ──
  at(D(0, '16:40'));
  const brokerData = isAir ? PARTNERS.brokerDelhiAir : PARTNERS.brokerDadri;
  const ba = await svc.assignBroker(ex, sid, { ...brokerData, acknowledgeRegistryResult: true });
  await svc.issueInvitation(ex, ba.id);
  at(D(1, '10:05'));
  await redeemBroker(ba);
  const b = brokerP(ba);
  await svc.updateMilestone(b, 'doc_review', { status: 'in_progress', reference: null, eventDate: dateOf(D(1, '')), remarks: null, evidenceDocId: null, evidenceException: null });

  let plCurrent = pl;
  if (plan.variant === 'doc_correction') {
    at(D(1, '12:30'));
    await svc.reviewDocument(b, ci.id, 'reviewed', null);
    await svc.reviewDocument(b, pl.id, 'correction_requested', 'Gross weight on the packing list (1,240 kg) does not match the invoice and weighment (1,160 kg). Please correct and re-issue.');
    const req = await svc.createRequest(b, { kind: 'info_request', category: 'corrected_packing_list', title: 'Corrected packing list needed', details: 'Packing list gross weight differs from the invoice. Please upload a corrected packing list so the Shipping Bill can be filed with consistent figures.', requiredAction: 'Upload corrected packing list', attachmentDocId: null });
    at(D(1, '18:10'));
    plCurrent = await svc.uploadDocument(ex, sid, file(`PackingList_${f.invoiceNo!.replace(/\//g, '-')}_rev1.pdf`, 'Packing List (revised)', [`Against invoice ${f.invoiceNo}`, `${f.packages} ${f.packageType}, ${f.quantity} ${f.quantityUnit}`, `Gross ${f.grossWeightKg} kg, net ${f.netWeightKg} kg`, `Volume ${f.volumeCbm} cbm`, 'Revision 1 – gross weight corrected']), { docType: 'packing_list', sharedWithBroker: true, replacesDocumentId: pl.id });
    await svc.replyToRequest(ex, req.id, 'Corrected packing list uploaded – gross weight is 1,160 kg as per the weighment slip. Sorry for the typo.', plCurrent.id);
    at(D(2, '10:20'));
    await svc.reviewDocument(b, plCurrent.id, 'reviewed', null);
    await svc.setRequestStatus(b, req.id, 'resolved', 'Revised packing list matches the invoice.');
  } else {
    at(D(1, '15:00'));
    await svc.reviewDocument(b, ci.id, 'reviewed', null);
    await svc.reviewDocument(b, pl.id, 'reviewed', null);
  }

  if (plan.outcome === 'new') {
    // Recently created: broker is reviewing and needs the HS code confirmed; transporter has not answered yet.
    at(D(1, '15:20'));
    await svc.createRequest(b, { kind: 'info_request', category: 'hs_code', title: 'Confirm product construction for HS classification', details: 'Please confirm whether the lamp bases are supplied with any electrical fittings, and share a product photo sheet. This decides the HS heading on the Shipping Bill.', requiredAction: 'Reply with details and upload a product photo sheet', attachmentDocId: null });
    at(D(3, '11:00'));
    await tr.inviteTransporter(ex, sid, transportInviteSchema.parse({ ...PARTNERS.truckMain, pickupAddress: FACTORY, deliveryLocation: TO_ICD, pickupDate: dateOf(D(10, '')), pickupWindow: '09:00–13:00', expectedDeliveryDate: dateOf(D(11, '')), handlingInstructions: 'Factory-stuffed 40ft container; ensure seal number is noted on the LR.', vehicleRequirements: '40ft container trailer' }));
    return { id: sid, ref };
  }

  // ── transporter ──
  at(D(1, '17:30'));
  const truckData = plan.truck === 'main' ? PARTNERS.truckMain : PARTNERS.truckAlt;
  const dest = isAir ? TO_DEL : plan.cfs ? TO_CFS : TO_ICD;
  const pickupDay = isAir ? 2 : 4;
  const inv = await tr.inviteTransporter(ex, sid, transportInviteSchema.parse({
    ...truckData, pickupAddress: FACTORY, deliveryLocation: dest, pickupDate: dateOf(D(pickupDay, '')), pickupWindow: isAir ? '10:00–12:00' : '09:00–13:00', expectedDeliveryDate: dateOf(D(pickupDay + (isAir ? 0 : 1), '')),
    handlingInstructions: isAir ? 'Fragile finished goods – keep cartons upright, no stacking above 4.' : plan.cfs ? 'Loose cartons for CFS stuffing. Tarpaulin cover required.' : 'Factory-stuffed container. Note container and seal number on the LR.',
    vehicleRequirements: isAir ? 'Closed LCV' : plan.cfs ? 'Closed body truck, 9 T' : '40ft container trailer',
  }));
  at(D(1, '19:05'));
  let ta = await redeemTruck(inv.assignmentId);
  const t = truckP(ta);
  await tr.respondToAssignment(t, ta.id, 'accept', null);
  at(D(2, '09:40'));
  const sch = await tr.proposeSchedule(t, ta.id, transportScheduleSchema.parse({ pickupDate: dateOf(D(pickupDay, '')), timeWindow: isAir ? '10:00–12:00' : '09:00–12:00', address: FACTORY, contactName: 'Salim (dispatch)', contactPhone: '+91 00000 60606', instructions: 'Gate pass to be ready at the factory gate.' }));
  at(D(2, '11:15'));
  await tr.respondSchedule(ex, ta.id, sch.id, 'confirm', null);

  // ── CFS (only where the cargo goes through the CFS) ──
  let wa: typeof warehouseAssignments.$inferSelect | null = null;
  if (plan.cfs) {
    at(D(2, '12:00'));
    const w = await wh.inviteWarehouse(ex, sid, warehouseInviteSchema.parse({ ...PARTNERS.cfs, expectedArrivalDate: dateOf(D(5, '')), expectedPackages: f.packages, responsibility: 'both', stuffingLocation: 'cfs', handlingInstructions: 'Stack cartons max 5 high. Photos of stuffing and seal please.', deliveryMode: 'copy_only' }));
    at(D(2, '15:30'));
    wa = await redeemCfs(w.assignment.id);
    await wh.respondToWarehouseAssignment(cfsP(wa), wa.id, 'accept', null);
  }

  // ── forwarder ──
  at(D(2, '13:10'));
  const fwdData = isAir ? PARTNERS.airFwd : PARTNERS.seaFwd;
  const fi = await fw.inviteForwarder(ex, sid, forwarderInviteSchema.parse({ ...fwdData, role: 'forwarder', scope: ['booking', 'documentation', 'main_carriage'], bookingInstructions: isAir ? 'Earliest direct flight please; shipper-load-and-count.' : `Book 1 x 40ft for ${f.destPort}. FOB terms – freight collect.`, deliveryMode: 'copy_only' }));
  at(D(2, '17:45'));
  const fa = await redeemFwd(fi.assignment.id);
  const fp = fwdP(fa);
  await fw.respondToForwarderAssignment(fp, fa.id, 'accept', null);
  // Air: the AWB is booked on the afternoon the forwarder accepts, before the cargo reaches the airline desk that evening.
  const bookedAt = isAir ? D(2, '18:05') : D(3, '12:30');
  at(bookedAt);
  const etdDay = isAir ? 3 : 14;
  const vessel = ['MV Coral Horizon', 'MV Saffron Bay', 'MV Northern Pearl', 'MV Kestrel Star'][index % 4]!;
  const booking = forwarderBookingSchema.parse(isAir
    ? { bookingRef: `DEMO-AWB-${bkSeq++}`, carrierName: fwdData.carrierName, flightNo: `GW ${510 + index}`, portOfLoading: 'Delhi (DEL)', portOfDischarge: f.destPort, etd: dateOf(D(etdDay, '')), eta: dateOf(D(etdDay + plan.transitDays, '')) }
    : { bookingRef: `DEMO-BKG-${bkSeq++}`, carrierName: fwdData.carrierName, vesselName: vessel, voyageNo: `${200 + index}W`, portOfLoading: 'Mundra', portOfDischarge: f.destPort, etd: dateOf(D(etdDay, '')), eta: dateOf(D(etdDay + plan.transitDays, '')), cutoffAt: `${dateOf(D(etdDay - 2, ''))} 18:00`, containerInfo: '1 x 40ft HC' });
  await fw.recordForwarderBooking(fp, fa.id, booking);
  await fw.recordForwarderMilestone(fp, fa.id, forwarderMilestoneSchema.parse({ type: 'booking_confirmed', occurredAt: isoAt(bookedAt), location: isAir ? 'Delhi' : 'Mundra' }));

  // ── vehicle & pickup ──
  at(D(pickupDay - 1, '17:20'));
  const regs = plan.truck === 'main' ? ['UP 21 DM 4021', 'UP 21 DM 7713'] : ['UP 21 GF 1188', 'UP 21 GF 3054'];
  await tr.allocateVehicle(t, ta.id, vehicleSchema.parse({ regNo: regs[0], vehicleType: isAir ? 'Closed LCV' : plan.cfs ? 'Closed body truck' : 'Container trailer', category: isAir ? 'lcv' : plan.cfs ? 'mcv' : 'container', capacity: isAir ? '2.5 T' : plan.cfs ? '9 T' : '40ft', ownership: 'owned', driverName: plan.truck === 'main' ? 'Ramesh Pal' : 'Gurdeep Singh', driverPhone: '+91 00000 7070' + (index % 10), plannedDate: dateOf(D(pickupDay, '')), plannedRoute: isAir ? 'Moradabad – NH9 – Delhi' : 'Moradabad – NH9 – Eastern Peripheral Expressway – Dadri' }));

  if (plan.variant === 'breakdown') {
    at(D(pickupDay, '08:10'));
    const issue = await tr.createIssue(t, ta.id, transportIssueSchema.parse({ category: 'vehicle_breakdown', description: 'Truck UP 21 DM 4021 has a clutch failure near Garhmukteshwar on the way to the factory. Arranging a replacement vehicle.', severity: 'medium', impact: 'Pickup moves to tomorrow morning.', proposedResolution: 'Replacement vehicle UP 21 DM 7713 tomorrow 09:00.' }));
    at(D(pickupDay, '09:25'));
    await tr.postMessage(ex, ta.id, { body: 'Noted. Tomorrow 9 am is fine – the cargo stays ready at the loading bay.', issueId: issue.id, kind: 'message' });
    await tr.setIssueStatus(ex, issue.id, 'under_discussion', null);
    at(D(pickupDay, '11:40'));
    const sch2 = await tr.proposeSchedule(t, ta.id, transportScheduleSchema.parse({ pickupDate: dateOf(D(pickupDay + 1, '')), timeWindow: '09:00–11:00', address: FACTORY, contactName: 'Salim (dispatch)', contactPhone: '+91 00000 60606', instructions: 'Revised after breakdown.' }));
    await tr.allocateVehicle(t, ta.id, vehicleSchema.parse({ regNo: regs[1], vehicleType: 'Closed body truck', category: 'mcv', capacity: '9 T', ownership: 'owned', driverName: 'Mahesh Kumar', driverPhone: '+91 00000 70719', plannedDate: dateOf(D(pickupDay + 1, '')), changeReason: 'Original truck broke down (clutch failure) – replaced.' }));
    at(D(pickupDay, '12:05'));
    await tr.respondSchedule(ex, ta.id, sch2.id, 'confirm', null);
    shift += 1;
    at(S(pickupDay, '15:30'));
    await tr.setIssueStatus(t, issue.id, 'resolved', 'Cargo picked up with the replacement truck.');
  }

  const pd = pickupDay;
  const tMs = async (type: string, time: string, extra: Record<string, unknown> = {}) => {
    at(S(pd, time));
    return tr.recordMilestone(t, ta.id, transportMilestoneSchema.parse({ type, occurredAt: isoAt(S(pd, time)), ...extra }));
  };
  await tMs('dispatched', '07:30');
  await tMs('arrived_pickup', '09:10', { location: 'Factory, Pakbara Road, Moradabad' });
  await tMs('loading_started', '09:25');
  // Factory → transporter: the exporter reports the handover, the transporter acknowledges it in its own workspace.
  at(S(pd, '11:35'));
  const [veh] = await db().select({ regNo: transportVehicles.regNo }).from(transportVehicles).where(and(eq(transportVehicles.assignmentId, ta.id), isNull(transportVehicles.replacedAt)));
  const pickupHo = await custody.initiateHandover(ex, sid, custodyInitiateSchema.parse({
    toType: 'transporter', location: 'Factory, Pakbara Road, Moradabad', handedAt: isoAt(S(pd, '11:35')), packages: f.packages, packageType: 'cartons', vehicleRegNo: veh?.regNo ?? null,
    condition: 'Cartons sealed and intact', remarks: 'Loaded under supervision of the dispatch supervisor.',
  }));
  at(S(pd, '11:45'));
  await custody.decideHandover(t, pickupHo.id, custodyDecisionSchema.parse({ decision: 'accept', receivedPackages: f.packages, remarks: null }));
  void tr.acknowledgePickup;
  const picked = await tMs('picked_up', '11:50', { packages: f.packages, condition: 'Cartons sealed and intact', location: 'Moradabad' });
  void picked;
  at(S(pd, '12:20'));
  const lr = await tr.uploadTransportDocument(t, ta.id, file(`LR_${ref}.pdf`, 'Lorry Receipt', [`LR No. DEMO-LR-${5100 + index}`, `Consignor: ${DEMO_ORG_NAME}`, `From Moradabad to ${dest}`, `${f.packages} packages, ${f.grossWeightKg} kg (said to contain)`]), { docType: 'lorry_receipt' });
  await tMs('in_transit', '12:30');
  if (stop(['processing'])) {
    // Current shipment: cargo delivered to the CFS and acknowledged there; transporter has not closed the job yet.
  }
  const arriveTime = isAir ? '17:40' : '18:20';
  await tMs('arrived_destination', arriveTime, { location: isAir ? 'Delhi Air Cargo Complex' : plan.cfs ? 'Hinterland CFS, Dadri' : 'ICD Dadri' });
  await tMs('presented_for_handover', isAir ? '18:00' : '18:45');
  at(S(pd, isAir ? '18:30' : '19:30'));
  const disputed = plan.variant === 'handover_dispute';
  // Transporter → CFS goes to the CFS's own workspace for acknowledgement; other receivers are not on CargoSync.
  const ho = await tr.recordHandover(t, ta.id, handoverSchema.parse({
    receiverType: plan.cfs ? 'warehouse' : 'external',
    receiverName: isAir ? 'Cargo acceptance desk' : plan.cfs ? 'Sunil Yadav' : 'ICD gate staff', receiverOrg: isAir ? `${PARTNERS.airFwd.companyName} (agent)` : plan.cfs ? PARTNERS.cfs.facilityName : 'ICD Dadri',
    location: isAir ? 'Delhi Air Cargo Complex' : plan.cfs ? 'Hinterland CFS, Dadri' : 'ICD Dadri', handedAt: isoAt(S(pd, isAir ? '18:30' : '19:30')), packages: f.packages, condition: 'No visible damage', documentId: lr.id,
    vehicleRegNo: veh?.regNo ?? null,
  }));
  if (wa) {
    at(S(pd, '20:12'));
    await custody.decideHandover(cfsP(wa), ho.id, custodyDecisionSchema.parse(disputed
      ? { decision: 'accept_with_discrepancy', receivedPackages: 418, remarks: 'Tally at unloading shows 418 cartons against 420 on the LR. Two cartons not found.' }
      : { decision: 'accept', receivedPackages: f.packages, remarks: null }));
  }
  if (plan.chat) {
    at(S(pd, '19:50'));
    await tr.postMessage(t, ta.id, { body: plan.cfs ? 'Cargo unloaded at the CFS. Tally sheet signed – photo attached to the LR.' : 'Container gated in. LR copy uploaded.', issueId: null, kind: 'message' });
  }
  if (plan.outcome === 'processing') {
    // CFS has acknowledged receipt; the transporter closes the job later
  } else {
    at(S(pd + 1, '10:15'));
    if (disputed) {
      await custody.respondHandover(t, ho.id, { remarks: 'Driver confirms 420 cartons were loaded at the factory (see the factory handover). Requesting a recount of the stack.', documentIds: [], idempotencyKey: null });
      at(S(pd + 1, '16:40'));
      await tr.postMessage(t, ta.id, { body: 'Driver confirms 420 were loaded at the factory. Requesting the CFS to recount the stack.', issueId: null, kind: 'message' });
      at(S(pd + 2, '11:30'));
      await custody.resolveHandover(cfsP(wa!), ho.id, { outcome: 'receipt_confirmed', remarks: 'Recount confirmed 420 cartons – two cartons had been stacked behind the pallet row. Tally sheet corrected.', idempotencyKey: null });
    } else if (!wa) {
      // Receiver (ICD gate / airline acceptance) is not on CargoSync: the exporter records it on their behalf.
      await tr.ackHandover(ex, ta.id, ho.id, 'acknowledge', null);
    }
    at(S(pd + (disputed ? 2 : 1), '12:00'));
    await tr.completeAssignment(t, ta.id);
  }
  ta = (await db().select().from(transportAssignments).where(eq(transportAssignments.id, ta.id)))[0]!;

  // ── CFS receiving, stuffing, handover ──
  if (wa) {
    const w = cfsP(wa);
    const wMs = async (type: string, day: number, time: string, extra: Record<string, unknown> = {}) => {
      at(S(day, time));
      return wh.recordWarehouseMilestone(w, wa!.id, warehouseMilestoneSchema.parse({ type, occurredAt: isoAt(S(day, time)), ...extra }));
    };
    await wMs('arrived_facility', pd, '18:25');
    await wMs('gate_in', pd, '18:50');
    await wMs('cargo_received', pd, '20:10');
    await wMs('package_count_confirmed', pd + (disputed ? 2 : 0), disputed ? '10:45' : '20:15', { packagesConfirmed: f.packages, remarks: disputed ? 'Recount after exporter query: 420 cartons.' : null });
    await wMs('condition_recorded', pd + (disputed ? 2 : 0), disputed ? '10:50' : '20:20', { condition: 'intact' });
    at(S(pd + 1, '09:30'));
    const gate = await wh.uploadWarehouseDocument(w, wa.id, file(`GateIn_${ref}.pdf`, 'CFS Gate-In Slip', [`Gate-in DEMO-GI-${8800 + index}`, `${f.packages} cartons received from ${truckData.businessName}`]), { docType: 'cfs_gate_in_slip' });
    void gate;
    if (plan.outcome === 'processing') {
      await wMs('stuffing_scheduled', pd + 2, '11:00', { remarks: 'Stuffing planned once the revised vessel cut-off is confirmed.' });
      at(S(pd + 2, '11:20'));
      await wh.postWarehouseMessage(w, wa.id, { body: 'Cargo is under cover in shed 3. We will stuff as soon as the forwarder confirms the new cut-off.', kind: 'message' });
    } else {
      const sDay = pd + (disputed ? 3 : 2);
      await wMs('stuffing_scheduled', sDay - 1, '15:00');
      await wMs('stuffing_started', sDay, '10:00');
      await wMs('stuffing_completed', sDay, '14:30', { containerNo: `DEMU${(4_100_000 + index * 37).toString().padStart(7, '0')}`, sealNo: `DEMO-SL-${60_100 + index}` });
      at(S(sDay, '15:10'));
      const stuffRep = await wh.uploadWarehouseDocument(w, wa.id, file(`Stuffing_${ref}.pdf`, 'Stuffing Report', [`Container DEMU${(4_100_000 + index * 37).toString().padStart(7, '0')}`, `Seal DEMO-SL-${60_100 + index}`, `${f.packages} cartons stuffed`]), { docType: 'stuffing_report' });
      at(S(sDay, '17:00'));
      const wh2 = await wh.recordWarehouseHandover(w, wa.id, warehouseHandoverSchema.parse({ receiverName: 'Rail terminal receiving clerk', receiverOrg: 'ICD Dadri', handedAt: isoAt(S(sDay, '17:00')), packages: f.packages, condition: 'intact', containerNo: `DEMU${(4_100_000 + index * 37).toString().padStart(7, '0')}`, sealNo: `DEMO-SL-${60_100 + index}`, documentId: stuffRep.id }));
      at(S(sDay + 1, '10:00'));
      await wh.ackWarehouseHandover(ex, wa.id, wh2.id, 'acknowledge', null);
      await wh.completeWarehouseAssignment(w, wa.id);
    }
  }

  // ── customs progress (broker reported) ──
  const sbDay = isAir ? 2 : pd + 1;
  at(S(sbDay - 1, '16:00'));
  await svc.updateMilestone(b, 'doc_review', { status: 'completed', reference: null, eventDate: dateOf(S(sbDay - 1, '')), remarks: null, evidenceDocId: null, evidenceException: null });
  await svc.updateMilestone(b, 'sb_filing', { status: 'preparing', reference: null, eventDate: null, remarks: null, evidenceDocId: null, evidenceException: null });
  at(S(sbDay, '12:40'));
  const sbNo = `DEMO-${sbSeq++}`;
  const sbDoc = await svc.uploadDocument(b, sid, file(`SB_Checklist_${ref}.pdf`, 'Shipping Bill checklist', [`Shipping Bill (demo) ${sbNo}`, `Port: ${isAir ? 'Delhi Air Cargo' : 'ICD Dadri'}`, `Invoice ${f.invoiceNo}`, `HS ${f.hsCode}`]), { docType: 'shipping_bill_checklist', sharedWithBroker: true });
  await svc.updateMilestone(b, 'sb_filing', { status: 'filed', reference: sbNo, eventDate: dateOf(S(sbDay, '')), remarks: 'Filed through the broker’s ICEGATE login. Reference recorded here by the broker.', evidenceDocId: sbDoc.id, evidenceException: null });

  if (plan.outcome === 'processing') {
    at(S(sbDay + 1, '11:00'));
    await svc.updateMilestone(b, 'assessment', { status: 'completed', reference: null, eventDate: dateOf(S(sbDay + 1, '')), remarks: 'Facilitated (RMS) – no assessment query.', evidenceDocId: null, evidenceException: null });
    await svc.updateMilestone(b, 'examination', { status: 'not_required', reference: null, eventDate: dateOf(S(sbDay + 1, '')), remarks: null, evidenceDocId: null, evidenceException: null });
    // Forwarder: vessel rolled over – a live exception on the newest sea shipment.
    at(D(9, '18:30'));
    await fw.recordForwarderMilestone(fp, fa.id, forwarderMilestoneSchema.parse({ type: 'delay_reported', occurredAt: isoAt(D(9, '18:30')), location: 'Mundra', remarks: 'Carrier has rolled the booking to the next sailing due to overbooking. Revised ETD below; cut-off moves accordingly.' }));
    await fw.recordForwarderBooking(fp, fa.id, forwarderBookingSchema.parse({ ...booking, vesselName: 'MV Saffron Bay', voyageNo: `${230 + index}W`, etd: dateOf(D(etdDay + 7, '')), eta: dateOf(D(etdDay + 7 + plan.transitDays, '')), cutoffAt: `${dateOf(D(etdDay + 5, ''))} 18:00`, changeReason: 'Rolled over by carrier (overbooking) – moved to next sailing.' }));
    at(D(9, '19:05'));
    await fw.postForwarderMessage(fp, fa.id, { body: 'Sorry for the rollover – this is the earliest confirmed space. Stuffing can go ahead two days before the new cut-off.', kind: 'message' });
    if (plan.tracking) {
      at(D(10, '10:00'));
      await createTrackingLink(ex, sid, trackingSettingsSchema.parse({ share: { milestones: true, schedule: true, exceptions: true, cargo: true, documents: false, partners: false }, documentIds: [], importerName: plan.buyer, expiresInDays: 90 }));
    }
    return { id: sid, ref };
  }

  if (plan.variant === 'customs_query') {
    at(S(sbDay + 1, '11:30'));
    await svc.updateMilestone(b, 'assessment', { status: 'query_raised', reference: null, eventDate: dateOf(S(sbDay + 1, '')), remarks: 'Officer asked for the product catalogue to confirm the description.', evidenceDocId: null, evidenceException: null });
    const q = await svc.createRequest(b, { kind: 'customs_query', category: 'goods_description', title: 'Customs query: confirm goods description', details: 'The assessing officer has asked for the product catalogue pages for the wall décor panels to confirm they are of brass and not plated iron.', requiredAction: 'Upload the catalogue pages and confirm the material', dateReceived: dateOf(S(sbDay + 1, '')), attachmentDocId: null });
    await svc.updateMilestone(b, 'examination', { status: 'required', reference: null, eventDate: dateOf(S(sbDay + 1, '')), remarks: 'Examination ordered alongside the query.', evidenceDocId: null, evidenceException: null });
    at(S(sbDay + 1, '17:20'));
    const cat = await svc.uploadDocument(ex, sid, file(`Catalogue_${ref}.pdf`, 'Product catalogue pages', ['Brass wall décor panels – solid brass sheet, hand-chased', 'Mirror frames – brass with glass']), { docType: 'other', title: 'Product catalogue pages (customs query)', sharedWithBroker: true });
    await svc.replyToRequest(ex, q.id, 'Catalogue pages uploaded. All panels and frames are solid brass sheet; no plating.', cat.id);
    at(S(sbDay + 2, '13:00'));
    await svc.setRequestStatus(b, q.id, 'broker_reviewing', null);
    await svc.updateMilestone(b, 'examination', { status: 'completed', reference: null, eventDate: dateOf(S(sbDay + 2, '')), remarks: 'Examination done at ICD; no discrepancy reported to us.', evidenceDocId: null, evidenceException: null });
    await svc.setRequestStatus(b, q.id, 'resolved', 'Catalogue submitted; officer closed the query.');
    await svc.updateMilestone(b, 'assessment', { status: 'completed', reference: null, eventDate: dateOf(S(sbDay + 2, '')), remarks: null, evidenceDocId: null, evidenceException: null });
    shift += 2;
  } else {
    at(S(sbDay + 1, isAir ? '08:30' : '10:30'));
    await svc.updateMilestone(b, 'assessment', { status: isAir ? 'not_applicable' : 'completed', reference: null, eventDate: dateOf(S(sbDay + 1, '')), remarks: isAir ? null : 'Facilitated (RMS) – no query.', evidenceDocId: null, evidenceException: null });
    await svc.updateMilestone(b, 'examination', { status: 'not_required', reference: null, eventDate: dateOf(S(sbDay + 1, '')), remarks: null, evidenceDocId: null, evidenceException: null });
  }
  at(S(sbDay + 1, isAir ? '10:30' : '17:45'));
  const leoNo = `DEMO-LEO-${sbSeq - 1}`;
  const leoDoc = await svc.uploadDocument(b, sid, file(`LEO_${ref}.pdf`, 'Let Export Order copy', [`LEO (demo) ${leoNo}`, `Shipping Bill ${sbNo}`]), { docType: 'leo_copy', sharedWithBroker: true });
  await svc.updateMilestone(b, 'leo', { status: 'issued', reference: leoNo, eventDate: dateOf(S(sbDay + 1, '')), remarks: null, evidenceDocId: leoDoc.id, evidenceException: null });

  // ── forwarder: handling, departure, documents, arrival ──
  const fMs = async (type: string, day: number, time: string, location: string, remarks?: string, documentId?: string) => {
    at(S(day, time));
    return fw.recordForwarderMilestone(fp, fa.id, forwarderMilestoneSchema.parse({ type, occurredAt: isoAt(S(day, time)), location, remarks: remarks ?? null, documentId: documentId ?? null }));
  };
  await fMs('cargo_received', isAir ? 2 : pd + (plan.cfs ? 3 : 1), isAir ? '19:00' : '11:00', isAir ? 'Delhi Air Cargo' : 'ICD Dadri');
  await fMs('gated_in_terminal', isAir ? 3 : etdDay - 2, isAir ? '06:30' : '09:15', isAir ? 'Delhi Air Cargo' : 'Mundra');
  if (plan.variant === 'rollover') {
    await fMs('delay_reported', etdDay - 1, '17:00', 'Mundra', 'Vessel omitted Mundra this week – booking rolled to the next sailing.');
    at(S(etdDay - 1, '17:10'));
    await fw.recordForwarderBooking(fp, fa.id, forwarderBookingSchema.parse({ ...booking, vesselName: 'MV Northern Pearl', voyageNo: `${260 + index}W`, etd: dateOf(S(etdDay + 6, '')), eta: dateOf(S(etdDay + 6 + plan.transitDays, '')), cutoffAt: `${dateOf(S(etdDay + 4, ''))} 18:00`, changeReason: 'Port omission by carrier – rolled to next sailing.' }));
    shift += 6;
  }
  await fMs('loaded', etdDay, isAir ? '13:10' : '22:40', isAir ? 'DEL' : 'Mundra');
  await fMs('departed', etdDay, isAir ? '14:05' : '23:55', isAir ? 'DEL' : 'Mundra');
  at(S(etdDay + 1, '11:30'));
  const tdoc = await fw.uploadForwarderDocument(fp, fa.id, file(`${isAir ? 'HAWB' : 'HBL'}_${ref}.pdf`, isAir ? 'House Air Waybill' : 'House Bill of Lading', [`${isAir ? 'HAWB' : 'HBL'} DEMO-${isAir ? 'HAWB' : 'HBL'}-${3300 + index}`, `Shipper: ${DEMO_ORG_NAME}`, `Consignee: ${plan.buyer}`, `${f.packages} packages, ${f.grossWeightKg} kg`]), { docType: isAir ? 'hawb' : 'hbl' });
  void tdoc;
  if (plan.chat && plan.outcome === 'in_transit') {
    at(S(etdDay + 1, '12:00'));
    await fw.postForwarderMessage(fp, fa.id, { body: 'Vessel sailed on schedule. Draft HBL approved copy uploaded; originals will be released once freight is confirmed by the consignee.', kind: 'message' });
  }
  if (plan.tracking && plan.outcome !== 'completed') {
    at(S(etdDay + 1, '15:00'));
    await createTrackingLink(ex, sid, trackingSettingsSchema.parse({ share: { milestones: true, schedule: true, exceptions: true, cargo: true, documents: false, partners: false }, documentIds: [], importerName: plan.buyer, expiresInDays: 90 }));
  }
  if (plan.outcome === 'in_transit') return { id: sid, ref };

  const arr = etdDay + plan.transitDays;
  await fMs('arrived_destination', arr, isAir ? '19:20' : '07:30', f.destPort!);
  if (plan.outcome === 'arrived') return { id: sid, ref };
  await fMs('delivered_destination', arr + (isAir ? 1 : 3), '14:00', f.destPort!, isAir ? 'Released to consignee’s broker.' : 'Container released to consignee after import clearance.');
  at(S(arr + (isAir ? 1 : 3), '16:00'));
  await fw.completeForwarderAssignment(fp, fa.id);
  at(S(arr + (isAir ? 2 : 5), '11:00'));
  await svc.completeShipment(ex, sid, null);
  return { id: sid, ref };
}

// ═════════════════════════════ entry points ═════════════════════════════
export async function demoExists() {
  const [u] = await db().select({ id: users.id }).from(users).where(eq(users.email, DEMO_EXPORTER_EMAIL));
  return !!u;
}

export interface DemoSeedResult {
  created: boolean;
  login: { email: string; password: string };
  shipments: { ref: string; outcome: Outcome }[];
}

/**
 * Creates the demo tenant once. Safe to call repeatedly: when the demo exporter already exists it does nothing.
 * Refused when demo mode is off (DEMO_ENABLED=false, the default in production).
 */
export async function seedCargoSyncDemo(): Promise<DemoSeedResult> {
  if (!config.demoEnabled) throw new Error('Demo mode is off (DEMO_ENABLED=false). The demo tenant is never created on such a server.');
  if (await demoExists()) return { created: false, login: { email: DEMO_EXPORTER_EMAIL, password: demoPassword() }, shipments: [] };
  offsetDays = Math.round((RealDate.parse(`${realToday()}T00:00:00Z`) - RealDate.parse(`${ANCHOR}T00:00:00Z`)) / 86400_000);
  sbSeq = 4_210_337;
  bkSeq = 70_418;
  const out: { ref: string; outcome: Outcome }[] = [];
  await withOutboundSuppressed(() =>
    withSimulatedClock(() =>
      tx(async () => {
        at(plus('2025-12-02 10:00', 0));
        const reg = await register(
          registerSchema.parse({ orgKind: 'exporter', orgName: DEMO_ORG_NAME, name: 'Imran Siddiqui', email: DEMO_EXPORTER_EMAIL, phone: '+91 00000 00001', password: demoPassword(), city: 'Moradabad', state: 'Uttar Pradesh', consent: true }),
          { ip: null, userAgent: 'cargosync-demo-seed' } as never,
          { isDemo: true, skipEmail: true },
        );
        const [org] = await db()
          .update(organizations)
          .set({ address: 'Plot B-22, Udyog Kendra, Pakbara Road, Moradabad, Uttar Pradesh 244001', contactEmail: DEMO_EXPORTER_EMAIL })
          .where(eq(organizations.id, reg.user.org.id))
          .returning();
        const ex: Exporter = { type: 'exporter', userId: reg.user.id, orgId: org!.id, name: 'Imran Siddiqui', orgName: org!.name };
        // Seed in order of creation so shipment references follow the calendar.
        const order = PLANS.map((p, i) => ({ p, i })).sort((a, b) => a.p.created.localeCompare(b.p.created));
        for (const { p, i } of order) {
          const r = await runShipment(ex, p, i);
          out.push({ ref: r.ref, outcome: p.outcome });
        }
        // Links in the demo were never emailed: record them honestly as shared manually.
        const shipIds = (await db().execute(sql`select id from export_shipments where org_id = ${org!.id}`)) as unknown as { rows: { id: string }[] };
        const ids = (shipIds.rows ?? (shipIds as unknown as { id: string }[])).map((r) => r.id);
        if (ids.length) {
          await db().update(brokerInvitations).set({ delivery: 'link_copied' }).where(inArray(brokerInvitations.shipmentId, ids));
          const tas = await db().select({ id: transportAssignments.id }).from(transportAssignments).where(inArray(transportAssignments.shipmentId, ids));
          if (tas.length) await db().update(transportInvitations).set({ delivery: 'link_copied' }).where(inArray(transportInvitations.assignmentId, tas.map((x) => x.id)));
        }
        // Older notifications would have been read by now; keep only the last few days unread.
        const cutoff = new RealDate(RealDate.parse(`${realToday()}T00:00:00+05:30`) - 4 * 86400_000);
        await db().update(notifications).set({ readAt: cutoff }).where(and(eq(notifications.userId, reg.user.id), lt(notifications.createdAt, cutoff)));
      }),
    ),
  );
  return { created: true, login: { email: DEMO_EXPORTER_EMAIL, password: demoPassword() }, shipments: out };
}

/** Counts that the demo should produce – used by tests and the CLI summary. */
export async function demoCounts() {
  const [u] = await db().select().from(users).where(eq(users.email, DEMO_EXPORTER_EMAIL));
  if (!u) return null;
  const q = async (s: ReturnType<typeof sql>) => {
    const r = (await db().execute(s)) as unknown as { rows: { n: number }[] };
    return Number((r.rows ?? (r as unknown as { n: number }[]))[0]!.n);
  };
  return {
    shipments: await q(sql`select count(*)::int as n from export_shipments where org_id = ${u.orgId}`),
    events: await q(sql`select count(*)::int as n from shipment_events e join export_shipments s on s.id = e.shipment_id where s.org_id = ${u.orgId}`),
    documents: await q(sql`select count(*)::int as n from cr_documents d join export_shipments s on s.id = d.shipment_id where s.org_id = ${u.orgId}`),
    users: await q(sql`select count(*)::int as n from users where org_id = ${u.orgId}`),
  };
}

