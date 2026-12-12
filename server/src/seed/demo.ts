import { and, eq } from 'drizzle-orm';
import { demoGstin, toMinor, shipmentCreateSchema, type QuoteCreateInput } from '@softlink/shared';
import { config } from '../config';
import { db } from '../db/client';
import { milestones, organizations, shipmentParties, tasks, users } from '../db/schema';
import { actorFor, register } from '../modules/auth/service';
import { findUserWithOrg } from '../modules/auth/repository';
import { decideKyc } from '../modules/admin/service';
import { confirmExtraction, reviewDocument, syncMismatchException, uploadDocument } from '../modules/documents/service';
import { raiseException, transitionException } from '../modules/exceptions/service';
import { askInfo, confirmHandover, createHandover, createPromise } from '../modules/intelligence/workspace';
import { sendTeam } from '../modules/intelligence/team';
import { createTaskLink, createBuyerLink } from '../modules/integrations/guest';
import { ensureShipmentConversation, postMessage, raiseQuery, replyQuery, resolveQuery } from '../modules/messaging/service';
import { rateProvider, submitKyc, updateMyOrg } from '../modules/organizations/service';
import { submitQuote } from '../modules/rfq/service';
import { updateMilestone } from '../modules/shipments/milestones';
import { inviteParty, respondToInvite } from '../modules/shipments/parties';
import { createShipment } from '../modules/shipments/service';
import { transitionTask } from '../modules/tasks/service';
import { hashPassword } from '../lib/crypto';
import { newId } from '../lib/ids';
import type { Actor } from '../lib/actor';
import { logger } from '../lib/logger';
import { makePdf, TINY_PNG } from './pdf';

/**
 * Demo data. Everything is created through the same service functions the app and API use, so
 * plans, tasks, permissions, audit log, notifications and exceptions are all real. Every demo
 * company and user is flagged is_demo; demo logins are refused when DEMO_ENABLED=false (default in
 * production). Dates are relative to the moment the seed runs. Audit-log timestamps show when the
 * seed ran; milestone dates show the simulated history.
 */
export const DEMO_PASSWORD = 'Softlink@2026';
const H = 3600_000;
const D = 24 * H;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

const STATE_CODE: Record<string, string> = {
  Maharashtra: '27', Gujarat: '24', 'Tamil Nadu': '33', Delhi: '07', 'Uttar Pradesh': '09', Punjab: '03', 'West Bengal': '19',
  Telangana: '36', Karnataka: '29', Kerala: '32', Rajasthan: '08', Bihar: '10',
};
let panSeq = 1000;
function demoPan(name: string) {
  const letters = name.replace(/[^A-Z]/gi, '').toUpperCase().padEnd(5, 'X');
  panSeq += 7;
  return `${letters.slice(0, 3)}C${letters[3]}${panSeq}${letters[4]}`;
}

interface ProviderSeed {
  key: string;
  name: string;
  city: string;
  state: string;
  user: string;
  categories: string[];
  modes: string[];
  lanes: string[];
  cargo: string[];
  ports: string[];
  states: string[];
  certs: string[];
  years: number;
  fleet?: number;
  sqft?: number;
  capacity?: 'available' | 'limited' | 'full';
  kyc?: 'approved' | 'pending' | 'none';
  cha?: string;
  description: string;
}

const PROVIDERS: ProviderSeed[] = [
  { key: 'oceanic', name: 'Oceanic Freight Forwarders', city: 'Mumbai', state: 'Maharashtra', user: 'Rahul Mehta', categories: ['freight_forwarder'], modes: ['sea_fcl', 'sea_lcl', 'air'], lanes: ['europe', 'north_america', 'middle_east', 'far_east'], cargo: ['general', 'hazardous', 'textiles', 'engineering', 'high_value'], ports: ['INNSA', 'INBOM4'], states: ['Maharashtra', 'Gujarat'], certs: ['FIATA', 'IATA', 'AEO-LO', 'ISO 9001'], years: 18, description: 'NVOCC and forwarder with weekly consolidations from JNPT to Europe and the US East Coast.' },
  { key: 'coromandel', name: 'Coromandel Logistics', city: 'Chennai', state: 'Tamil Nadu', user: 'Lakshmi Narayanan', categories: ['freight_forwarder', 'customs_broker'], modes: ['sea_fcl', 'sea_lcl', 'air'], lanes: ['europe', 'south_east_asia', 'north_america'], cargo: ['general', 'textiles', 'perishable', 'reefer'], ports: ['INMAA', 'INTUT', 'INMAA4'], states: ['Tamil Nadu', 'Karnataka', 'Kerala'], certs: ['FIATA', 'AEO-T1'], years: 14, cha: 'CHA/CHN/2011/0457', description: 'Textile-cluster specialists serving Tiruppur, Coimbatore and Karur exporters through Chennai and Tuticorin.' },
  { key: 'swift', name: 'Swift Customs Brokers', city: 'Navi Mumbai', state: 'Maharashtra', user: 'Anil Kulkarni', categories: ['customs_broker'], modes: ['sea_fcl', 'sea_lcl', 'air'], lanes: ['europe', 'north_america', 'middle_east', 'far_east', 'africa'], cargo: ['general', 'hazardous', 'pharma', 'engineering', 'agri'], ports: ['INNSA', 'INBOM4'], states: ['Maharashtra'], certs: ['AEO-T2'], years: 22, cha: 'R-11/MUM/2004', description: 'Licensed customs broker at JNPT and Mumbai Air Cargo. Shipping bill filing, RoDTEP and drawback.' },
  { key: 'chennaicha', name: 'Chennai Port Clearing Agency', city: 'Chennai', state: 'Tamil Nadu', user: 'Senthil Kumar', categories: ['customs_broker'], modes: ['sea_fcl', 'sea_lcl', 'air'], lanes: ['europe', 'south_east_asia'], cargo: ['general', 'textiles', 'perishable', 'agri'], ports: ['INMAA', 'INMAA4'], states: ['Tamil Nadu'], certs: [], years: 9, cha: 'CHA/CHN/2016/0912', description: 'Customs clearance and documentation at Chennai port and the air cargo complex.' },
  { key: 'kaveri', name: 'Kaveri Roadways', city: 'Tiruppur', state: 'Tamil Nadu', user: 'Murugan Pillai', categories: ['transporter'], modes: ['road'], lanes: [], cargo: ['general', 'textiles'], ports: ['INMAA', 'INTUT', 'INCOK'], states: ['Tamil Nadu', 'Karnataka', 'Kerala'], certs: [], years: 11, fleet: 85, description: 'Container haulage from Tiruppur and Coimbatore to Chennai, Tuticorin and Kochi. GPS-tracked fleet.' },
  { key: 'western', name: 'Western Express Carriers', city: 'Bhiwandi', state: 'Maharashtra', user: 'Sanjay Patil', categories: ['transporter', 'warehouse'], modes: ['road'], lanes: [], cargo: ['general', 'engineering', 'hazardous', 'oversized'], ports: ['INNSA', 'INMUN'], states: ['Maharashtra', 'Gujarat', 'Madhya Pradesh'], certs: ['ISO 9001', 'DG certified'], years: 16, fleet: 220, sqft: 150000, capacity: 'limited', description: 'Trailer and over-dimensional transport to JNPT and Mundra, plus bonded warehousing in Bhiwandi.' },
  { key: 'himalaya', name: 'Himalaya Border Transport', city: 'Raxaul', state: 'Bihar', user: 'Subhash Yadav', categories: ['transporter'], modes: ['road'], lanes: ['saarc'], cargo: ['general', 'agri', 'engineering'], ports: ['INRXL6', 'INPTD6', 'INCCU'], states: ['Bihar', 'West Bengal', 'Uttar Pradesh', 'Maharashtra'], certs: [], years: 12, fleet: 60, description: 'Cross-border trucking to Nepal (Raxaul–Birgunj) and Bangladesh (Petrapole–Benapole).' },
  { key: 'bluewave', name: 'Bluewave Container Lines', city: 'Mumbai', state: 'Maharashtra', user: 'Farah Khan', categories: ['shipping_line'], modes: ['sea_fcl', 'sea_lcl'], lanes: ['europe', 'north_america', 'middle_east', 'far_east', 'africa'], cargo: ['general', 'reefer', 'hazardous', 'textiles', 'engineering', 'perishable'], ports: ['INNSA', 'INMUN', 'INMAA'], states: [], certs: ['ISO 9001'], years: 30, description: 'Weekly services from Nhava Sheva, Mundra and Chennai to North Europe, the US East Coast and the Gulf.' },
  { key: 'gulfstar', name: 'Gulf Star Shipping', city: 'Mundra', state: 'Gujarat', user: 'Imran Shaikh', categories: ['shipping_line'], modes: ['sea_fcl', 'sea_lcl'], lanes: ['middle_east', 'africa'], cargo: ['general', 'agri'], ports: ['INMUN', 'INPAV', 'INNSA'], states: [], certs: [], years: 12, description: 'Feeder services from Mundra, Pipavav and Nhava Sheva to Jebel Ali, Sohar and East Africa.' },
  { key: 'skybridge', name: 'Skybridge Air Cargo', city: 'Delhi', state: 'Delhi', user: 'Kavita Arora', categories: ['freight_forwarder'], modes: ['air'], lanes: ['europe', 'north_america', 'middle_east', 'south_east_asia'], cargo: ['general', 'pharma', 'perishable', 'high_value', 'textiles'], ports: ['INDEL4', 'INBOM4'], states: ['Delhi', 'Haryana', 'Uttar Pradesh', 'Punjab'], certs: ['IATA', 'GDP (pharma)'], years: 10, description: 'IATA air freight agent at Delhi and Mumbai with temperature-controlled pharma handling.' },
  { key: 'moradabad', name: 'Moradabad Export Logistics', city: 'Moradabad', state: 'Uttar Pradesh', user: 'Vikas Agarwal', categories: ['freight_forwarder', 'transporter'], modes: ['sea_fcl', 'sea_lcl', 'road'], lanes: ['europe', 'north_america'], cargo: ['general', 'engineering', 'high_value'], ports: ['INTKD6', 'INNSA', 'INMUN'], states: ['Uttar Pradesh', 'Delhi'], certs: ['MTO licence'], years: 8, description: 'Handicraft and brassware consolidation via ICD Tughlakabad and rail to JNPT/Mundra.' },
  { key: 'delhicha', name: 'Delhi ICD Clearing House', city: 'Delhi', state: 'Delhi', user: 'Pooja Sharma', categories: ['customs_broker'], modes: ['sea_fcl', 'sea_lcl', 'air', 'road'], lanes: ['europe', 'north_america', 'middle_east'], cargo: ['general', 'engineering', 'high_value'], ports: ['INTKD6', 'INDEL4'], states: ['Delhi', 'Haryana', 'Uttar Pradesh'], certs: ['AEO-T1'], years: 15, cha: 'CB/DEL/2010/233', description: 'Customs brokerage at ICD Tughlakabad, Patparganj and Delhi Air Cargo.' },
  { key: 'gujwh', name: 'Gujarat Warehousing & CFS', city: 'Ahmedabad', state: 'Gujarat', user: 'Hiren Desai', categories: ['warehouse'], modes: ['sea_fcl', 'sea_lcl', 'road'], lanes: [], cargo: ['general', 'agri', 'hazardous'], ports: ['INMUN', 'INPAV'], states: ['Gujarat', 'Rajasthan'], certs: ['WDRA'], years: 13, sqft: 300000, description: 'Container freight station near Mundra and WDRA-registered agri warehousing.' },
  { key: 'safecargo', name: 'SafeCargo Insurance Brokers', city: 'Mumbai', state: 'Maharashtra', user: 'Meera Iyer', categories: ['insurance'], modes: ['sea_fcl', 'sea_lcl', 'air', 'road'], lanes: ['europe', 'north_america', 'middle_east', 'far_east', 'south_east_asia', 'africa', 'saarc'], cargo: ['general', 'high_value', 'hazardous', 'pharma', 'textiles', 'engineering', 'agri', 'perishable'], ports: [], states: ['Maharashtra', 'Gujarat', 'Tamil Nadu', 'Delhi'], certs: [], years: 20, description: 'Marine cargo insurance – single-transit and open covers, ICC (A), with claims support.' },
  { key: 'qualityfirst', name: 'QualityFirst Inspections', city: 'Delhi', state: 'Delhi', user: 'Arvind Rao', categories: ['inspection'], modes: [], lanes: ['europe', 'north_america'], cargo: ['general', 'textiles', 'engineering', 'agri'], ports: [], states: ['Delhi', 'Uttar Pradesh', 'Haryana', 'Rajasthan'], certs: ['ISO 9001'], years: 9, description: 'Pre-shipment inspection, AQL sampling and third-party certificates for EU and US buyers.' },
  { key: 'sahyadri', name: 'Sahyadri Agri Inspection Services', city: 'Nashik', state: 'Maharashtra', user: 'Ganesh Pawar', categories: ['inspection'], modes: [], lanes: ['europe', 'middle_east', 'saarc', 'south_east_asia'], cargo: ['agri', 'perishable', 'reefer'], ports: ['INNSA'], states: ['Maharashtra', 'Gujarat'], certs: ['ISO 9001'], years: 11, description: 'Residue testing, quality certificates and phytosanitary application support for grapes, onions and spices.' },
  { key: 'greenpack', name: 'GreenPack Fumigation', city: 'Chennai', state: 'Tamil Nadu', user: 'Revathi Subramanian', categories: ['packaging'], modes: [], lanes: [], cargo: ['general', 'agri', 'perishable', 'textiles'], ports: ['INMAA', 'INTUT'], states: ['Tamil Nadu'], certs: [], years: 7, description: 'ISPM-15 fumigation, export packing and lashing at Chennai and Tuticorin.' },
  { key: 'punecargo', name: 'Pune Cargo Movers', city: 'Pune', state: 'Maharashtra', user: 'Rohit Deshmukh', categories: ['transporter'], modes: ['road'], lanes: [], cargo: ['general', 'engineering', 'oversized'], ports: ['INNSA', 'INBOM4'], states: ['Maharashtra', 'Karnataka'], certs: [], years: 6, fleet: 45, kyc: 'pending', description: 'Engineering goods haulage from the Chakan and Ranjangaon industrial belts to JNPT and Mumbai air cargo.' },
  { key: 'deccanfreight', name: 'Deccan Freight Solutions', city: 'Hyderabad', state: 'Telangana', user: 'Srinivas Reddy', categories: ['freight_forwarder'], modes: ['sea_fcl', 'air'], lanes: ['middle_east', 'south_east_asia', 'africa'], cargo: ['general', 'pharma'], ports: ['INMAA', 'INNSA'], states: ['Telangana', 'Andhra Pradesh'], certs: [], years: 5, kyc: 'none', description: 'Pharma and bulk drug forwarding from Hyderabad to the Gulf and Africa.' },
  { key: 'konkan', name: 'Konkan Customs Services', city: 'Navi Mumbai', state: 'Maharashtra', user: 'Prakash Sawant', categories: ['customs_broker'], modes: ['sea_fcl', 'sea_lcl'], lanes: [], cargo: ['general', 'engineering', 'agri'], ports: ['INNSA'], states: ['Maharashtra'], certs: [], years: 4, cha: 'R-07/MUM/2022', kyc: 'pending', description: 'Affordable customs broker services for first-time MSME exporters at JNPT.' },
  { key: 'tuticorin', name: 'Tuticorin Shipping Agencies', city: 'Tuticorin', state: 'Tamil Nadu', user: 'Joseph Fernando', categories: ['freight_forwarder', 'shipping_line'], modes: ['sea_fcl', 'sea_lcl'], lanes: ['south_east_asia', 'far_east', 'middle_east', 'europe'], cargo: ['general', 'agri', 'textiles'], ports: ['INTUT', 'INMAA'], states: ['Tamil Nadu', 'Kerala'], certs: ['FIATA'], years: 12, description: 'Liner agency and forwarding at V.O. Chidambaranar Port, Tuticorin.' },
  { key: 'coldchain', name: 'ColdChain Express', city: 'Pune', state: 'Maharashtra', user: 'Aditi Joshi', categories: ['transporter', 'warehouse'], modes: ['road'], lanes: [], cargo: ['general', 'reefer', 'perishable', 'pharma'], ports: ['INNSA', 'INBOM4'], states: ['Maharashtra', 'Gujarat', 'Karnataka'], certs: ['GDP (pharma)'], years: 7, fleet: 40, sqft: 40000, description: 'Reefer trucks with genset and GDP-compliant cold storage for grapes, pharma and perishables.' },
  { key: 'punjabhwy', name: 'Punjab Highway Logistics', city: 'Ludhiana', state: 'Punjab', user: 'Gurpreet Singh', categories: ['transporter'], modes: ['road'], lanes: [], cargo: ['general', 'textiles', 'engineering'], ports: ['INLDH6', 'INTKD6', 'INMUN'], states: ['Punjab', 'Haryana', 'Delhi'], certs: [], years: 15, fleet: 120, capacity: 'full', description: 'Container and full-truck-load services from Ludhiana ICD to Mundra and Pipavav.' },
  { key: 'raxaulcha', name: 'Raxaul Border Clearing Agency', city: 'Raxaul', state: 'Bihar', user: 'Manoj Prasad', categories: ['customs_broker'], modes: ['road'], lanes: ['saarc'], cargo: ['general', 'agri', 'engineering'], ports: ['INRXL6'], states: ['Bihar', 'Maharashtra', 'Uttar Pradesh'], certs: [], years: 10, cha: 'CB/PAT/2014/061', description: 'Land customs station clearance at Raxaul for Nepal-bound trucks; ICEGATE filing.' },
  { key: 'nsconsol', name: 'Nhava Sheva Consolidators', city: 'Navi Mumbai', state: 'Maharashtra', user: 'Sameer Shaikh', categories: ['freight_forwarder'], modes: ['sea_lcl', 'sea_fcl'], lanes: ['middle_east', 'south_east_asia', 'africa', 'europe'], cargo: ['general', 'agri', 'textiles'], ports: ['INNSA'], states: ['Maharashtra'], certs: ['FIATA', 'MTO licence'], years: 9, description: 'Weekly LCL consolidation from JNPT to Jebel Ali, Singapore and Mombasa. Ideal for 1–10 tonne shipments.' },
  { key: 'jnptcfs', name: 'JNPT Container Freight Station', city: 'Navi Mumbai', state: 'Maharashtra', user: 'Nitin Bhosale', categories: ['warehouse'], modes: ['sea_lcl', 'sea_fcl'], lanes: [], cargo: ['general', 'agri', 'engineering', 'textiles'], ports: ['INNSA'], states: ['Maharashtra'], certs: ['AEO-LO'], years: 17, sqft: 220000, description: 'Customs-notified CFS at JNPT: LCL receiving, stuffing, examination and palletising.' },
  { key: 'tradedocs', name: 'TradeDocs Export Documentation', city: 'Mumbai', state: 'Maharashtra', user: 'Ritu Malhotra', categories: ['other'], modes: [], lanes: [], cargo: ['general'], ports: [], states: ['Maharashtra', 'Gujarat'], certs: [], years: 6, description: 'Certificate of origin applications, LC document checking and export incentive filings.' },
];

const EXPORTERS = [
  { key: 'kesar', name: 'Kesar Agro Exports', city: 'Nashik', state: 'Maharashtra', user: 'Priya Deshmukh', email: 'priya@kesaragro.demo', kyc: 'approved' as const, description: 'Grapes, dehydrated onion and spices from the Nashik belt. 3-star export house.' },
  { key: 'tiruppur', name: 'Tiruppur Knit Works', city: 'Tiruppur', state: 'Tamil Nadu', user: 'Arjun Raman', email: 'arjun@tiruppurknits.demo', kyc: 'approved' as const, description: 'Knitted cotton apparel and home linen for EU retailers. 240 employees.' },
  { key: 'deccan', name: 'Deccan Precision Components', city: 'Pune', state: 'Maharashtra', user: 'Meera Kulkarni', email: 'meera@deccanprecision.demo', kyc: 'pending' as const, description: 'CNC-machined flanges and valve bodies for oil & gas customers in the US and Gulf.' },
];

const emailFor = (key: string) => `ops@${key}.demo`;

async function actorByEmail(email: string): Promise<Actor> {
  const [u] = await db().select().from(users).where(eq(users.email, email));
  const row = await findUserWithOrg(u!.id);
  return actorFor(row!.user, row!.org, 'ui');
}

async function partyTask(shipmentId: string, orgId: string, code: string) {
  const [m] = await db().select().from(milestones).where(and(eq(milestones.shipmentId, shipmentId), eq(milestones.code, code)));
  const [t] = await db().select().from(tasks).where(and(eq(tasks.shipmentId, shipmentId), eq(tasks.milestoneId, m!.id), eq(tasks.assigneeOrgId, orgId)));
  return t!;
}

async function milestoneId(shipmentId: string, code: string) {
  const [m] = await db().select().from(milestones).where(and(eq(milestones.shipmentId, shipmentId), eq(milestones.code, code)));
  return m!.id;
}

/** Complete milestones in order. Each step is done by the partner holding its role, else by the exporter on their behalf. */
async function complete(shipmentId: string, exporter: Actor, roleActors: Record<string, Actor>, steps: [code: string, offsetMs: number, location?: string][]) {
  for (const [code, offset, location] of steps) {
    const [m] = await db().select().from(milestones).where(and(eq(milestones.shipmentId, shipmentId), eq(milestones.code, code)));
    const who = roleActors[m!.ownerRole] ?? exporter;
    await updateMilestone(who, m!.id, { status: 'done', actualAt: at(offset), location: location ?? null });
  }
}

async function join(exporter: Actor, shipmentId: string, provider: Actor, role: string) {
  const p = await inviteParty(exporter, shipmentId, { orgId: provider.orgId!, role, message: 'Same team as last time – please accept.' });
  await respondToInvite(provider, p.id, true);
}

async function upload(actor: Actor, shipmentId: string, docType: string, filename: string, title: string, lines: string[], extra: { visibility?: 'all_parties' | 'roles' | 'orgs' | 'private'; roles?: string[] } = {}) {
  const buf = filename.endsWith('.png') ? TINY_PNG : makePdf(title, lines);
  return uploadDocument(actor, shipmentId, { buffer: buf, originalname: filename }, { docType, title, visibility: extra.visibility ?? 'all_parties', roles: extra.roles ?? [], orgIds: [], replacesDocumentId: null });
}

const quote = (currency: 'INR' | 'USD', items: [string, number, string, number][], validDays: number, transitDays: number | null, inclusions: string[], exclusions: string[], notes?: string): QuoteCreateInput => ({
  currency,
  validUntil: at(validDays * D),
  transitDays,
  items: items.map(([description, quantity, unit, price]) => ({ description, quantity, unit, unitPriceMinor: toMinor(price, currency) })),
  inclusions,
  exclusions,
  notes: notes ?? null,
});

export async function seedDemo() {
  const t0 = Date.now();
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  // ── platform admin (bootstrap: the only row not created through registration) ──
  const platformId = newId('org');
  await db().insert(organizations).values({ id: platformId, kind: 'platform', name: 'Softlink Platform', city: 'Mumbai', state: 'Maharashtra', isDemo: true, kycStatus: 'approved' });
  await db().insert(users).values({ id: newId('usr'), orgId: platformId, email: 'admin@softlink.demo', name: 'Platform Admin', passwordHash, role: 'owner', emailVerifiedAt: new Date(), isDemo: true });
  const admin = await actorByEmail('admin@softlink.demo');

  const meta = { userAgent: 'seed', ip: '127.0.0.1' };
  // ── providers ──
  const P: Record<string, Actor> = {};
  for (const p of PROVIDERS) {
    await register({ orgKind: 'provider', orgName: p.name, name: p.user, email: emailFor(p.key), password: DEMO_PASSWORD, city: p.city, state: p.state, categories: p.categories as never, consent: true, locale: 'en' }, meta, { isDemo: true });
    const a = await actorByEmail(emailFor(p.key));
    await updateMyOrg(a, {
      description: p.description, modes: p.modes, ports: p.ports, statesCovered: p.states, tradeLanes: p.lanes, cargoTypes: p.cargo, certifications: p.certs,
      yearsInBusiness: p.years, fleetSize: p.fleet ?? null, warehouseSqft: p.sqft ?? null, capacityStatus: p.capacity ?? 'available',
      phone: `+91 98${String(20000000 + p.key.length * 1234567).slice(0, 8)}`, website: `https://${p.key}.example.in`,
    });
    if (p.kyc !== 'none') {
      const pan = demoPan(p.name);
      await submitKyc(a, { pan, gstin: demoGstin(STATE_CODE[p.state] ?? '27', pan), iec: null, chaLicence: p.cha ?? null });
      if (p.kyc !== 'pending') await decideKyc(admin, a.orgId!, 'approved', 'Registration certificate and GST certificate checked against the details (demo)');
    }
    P[p.key] = a;
  }

  // ── exporters ──
  const E: Record<string, Actor> = {};
  for (const e of EXPORTERS) {
    await register({ orgKind: 'exporter', orgName: e.name, name: e.user, email: e.email, password: DEMO_PASSWORD, city: e.city, state: e.state, categories: [], consent: true, locale: 'en' }, meta, { isDemo: true });
    const a = await actorByEmail(e.email);
    await updateMyOrg(a, { description: e.description, phone: '+91 98220 11223' });
    const pan = demoPan(e.name);
    await submitKyc(a, { pan, gstin: demoGstin(STATE_CODE[e.state]!, pan), iec: pan });
    if (e.kyc === 'approved') await decideKyc(admin, a.orgId!, 'approved', 'IEC and GST certificate checked (demo)');
    E[e.key] = a;
  }
  const kesar = E.kesar!;
  const knit = E.tiruppur!;
  const deccan = E.deccan!;

  // ════ S1 · NEW – Kesar: spices to Dubai, nothing arranged yet (Team Builder demo) ════
  const s1 = await createShipment(kesar, shipmentCreateSchema.parse({
    title: 'Turmeric and cumin – Al Noor Trading, Dubai', mode: 'sea_lcl', incoterm: 'FOB', buyerName: 'Al Noor Foodstuff Trading LLC', buyerAddress: 'Al Ras, Deira, Dubai, UAE', buyerEmail: 'purchase@alnoor.example',
    consigneeName: 'Al Noor Foodstuff Trading LLC', commodity: 'Turmeric fingers and cumin seeds, 25 kg PP bags', hsCode: '09103020', cargoType: 'agri', hazardous: false,
    originCity: 'Panvel', originState: 'Maharashtra', pickupAddress: 'Kesar Agro warehouse, Plot 14, Taloja MIDC, Panvel', originPort: 'INNSA', destCountry: 'United Arab Emirates', destPort: 'AEJEA Jebel Ali', destCity: 'Dubai',
    packages: 80, packageType: 'bags', grossWeightKg: 2040, netWeightKg: 2000, volumeCbm: 4.2, containers: [], invoiceValueMinor: toMinor(6800, 'USD'), invoiceCurrency: 'USD', paymentTerms: '30% advance, 70% against documents',
    cargoReadyDate: at(10 * D), etd: at(16 * D), eta: at(21 * D), notes: 'Buyer wants a certificate of origin for CEPA duty benefit.',
  }), { isDemo: true });

  // ════ S2 · QUOTING – Tiruppur: T-shirts to Hamburg, team requests sent, quotes coming in ════
  const s2 = await createShipment(knit, shipmentCreateSchema.parse({
    title: 'Knitted T-shirts SS27 – Nordic Apparel, Hamburg', mode: 'sea_fcl', incoterm: 'FOB', buyerName: 'Nordic Apparel GmbH', buyerAddress: 'Grosse Elbstrasse 145, 22767 Hamburg, Germany', buyerEmail: 'logistics@nordicapparel.example',
    consigneeName: 'Nordic Apparel GmbH', consigneeAddress: 'Lager 3, Billbrookdeich 210, 22113 Hamburg', poNumber: 'NA-PO-4471', invoiceNo: 'TKW/26-27/118', commodity: 'Knitted cotton T-shirts, 100% cotton', hsCode: '61091000', cargoType: 'textiles', hazardous: false,
    originCity: 'Tiruppur', originState: 'Tamil Nadu', pickupAddress: 'Tiruppur Knit Works, SIDCO Industrial Estate, Tiruppur 641604', originPort: 'INMAA', destCountry: 'Germany', destPort: 'DEHAM Hamburg', destCity: 'Hamburg',
    packages: 410, packageType: 'cartons', grossWeightKg: 8200, netWeightKg: 7600, volumeCbm: 58, containers: [{ type: '40HC', count: 1 }], invoiceValueMinor: toMinor(64000, 'USD'), invoiceCurrency: 'USD', paymentTerms: 'LC at sight',
    cargoReadyDate: at(8 * D), etd: at(12 * D), eta: at(38 * D),
  }), { isDemo: true });
  const team = await sendTeam(knit, s2.id, {
    members: [
      { role: 'freight_forwarder', orgId: P.coromandel!.orgId! },
      { role: 'freight_forwarder', orgId: P.tuticorin!.orgId! },
      { role: 'freight_forwarder', orgId: P.oceanic!.orgId! },
      { role: 'customs_broker', orgId: P.chennaicha!.orgId! },
      { role: 'transporter', orgId: P.kaveri!.orgId! },
    ],
    message: 'FOB Chennai, 1×40HC, cargo ready in 8 days. Please quote by the deadline.',
    quoteDeadline: at(3 * D),
  });
  const fwdReq = team.results.find((r) => r.role === 'freight_forwarder')!.requestId;
  const trReq = team.results.find((r) => r.role === 'transporter')!.requestId;
  await submitQuote(P.coromandel!, fwdReq, quote('USD', [['Ocean freight Chennai–Hamburg 40HC', 1, 'container', 1450], ['Origin THC and documentation', 1, 'shipment', 260], ['BL fee', 1, 'shipment', 45]], 10, 26, ['Ocean freight', 'Origin THC', 'BL issuance'], ['Destination charges', 'Insurance', 'Customs duty'], 'Weekly sailing via Colombo; free time 14 days at destination.'));
  await submitQuote(P.tuticorin!, fwdReq, quote('USD', [['Ocean freight Chennai–Hamburg 40HC', 1, 'container', 1380], ['Origin THC', 1, 'shipment', 240], ['Documentation', 1, 'shipment', 60]], 7, 29, ['Ocean freight', 'Origin THC'], ['Destination charges', 'BL courier'], 'Transhipment via Port Klang.'));
  await submitQuote(P.kaveri!, trReq, quote('INR', [['Tiruppur–Chennai port, 40HC trailer', 1, 'trip', 38000], ['Toll and loading/unloading', 1, 'trip', 4500]], 14, 1, ['GPS tracking', 'Driver bata'], ['Detention after 24 h: ₹2,500/day'], 'Empty pick-up from CONCOR yard included.'));

  // ════ S3 · IN TRANSIT – Deccan: flanges to Houston, CIF, sailed 3 days ago ════
  const s3 = await createShipment(deccan, shipmentCreateSchema.parse({
    title: 'CNC flanges and valve bodies – Gulfline Supply, Houston', mode: 'sea_fcl', incoterm: 'CIF', buyerName: 'Gulfline Supply Inc.', buyerAddress: '8800 Clinton Dr, Houston TX 77029, USA', buyerEmail: 'receiving@gulfline.example',
    consigneeName: 'Gulfline Supply Inc.', consigneeAddress: '8800 Clinton Dr, Houston TX 77029, USA', poNumber: 'GL-77120', invoiceNo: 'DPC/EXP/2026/091', commodity: 'Forged steel flanges and valve bodies', hsCode: '73079190', cargoType: 'engineering', hazardous: false,
    originCity: 'Pune', originState: 'Maharashtra', pickupAddress: 'Deccan Precision Components, Gat 412, Chakan MIDC Phase II, Pune', originPort: 'INNSA', destCountry: 'United States', destPort: 'USHOU Houston', destCity: 'Houston',
    packages: 24, packageType: 'crates', grossWeightKg: 18450, netWeightKg: 17900, volumeCbm: 26, containers: [{ type: '20GP', count: 1 }], invoiceValueMinor: toMinor(92500, 'USD'), invoiceCurrency: 'USD', paymentTerms: 'Net 60',
    cargoReadyDate: at(-6 * D), etd: at(-3 * D), eta: at(24 * D),
  }), { isDemo: true });
  for (const [prov, role] of [[P.oceanic!, 'freight_forwarder'], [P.swift!, 'customs_broker'], [P.punecargo!, 'transporter'], [P.bluewave!, 'shipping_line'], [P.safecargo!, 'insurance']] as const) await join(deccan, s3.id, prov, role);
  const s3roles = { freight_forwarder: P.oceanic!, customs_broker: P.swift!, transporter: P.punecargo!, shipping_line: P.bluewave! };
  for (const code of ['EMPTY_PICKED', 'GATE_IN']) await transitionTask(P.punecargo!, (await partyTask(s3.id, P.punecargo!.orgId!, code)).id, { to: 'accepted' });
  await complete(s3.id, deccan, s3roles, [
    ['BOOKING_CONFIRMED', -9 * D], ['EMPTY_PICKED', -7 * D - 4 * H, 'Speedy CFS empty yard, Chakan'], ['STUFFED', -6 * D - 20 * H, 'Chakan factory'], ['SB_FILED', -6 * D - 10 * H], ['SI_SUBMITTED', -6 * D],
    ['VGM_SUBMITTED', -5 * D - 18 * H], ['GATE_IN', -5 * D - 6 * H, 'JNPT – NSICT gate 2'], ['LEO_GRANTED', -4 * D - 20 * H, 'JNPT'], ['LOADED', -3 * D - 10 * H, 'NSICT berth 3'], ['DEPARTED', -3 * D, 'Nhava Sheva'], ['BL_ISSUED', -2 * D],
  ]);
  const inv3 = await upload(deccan, s3.id, 'commercial_invoice', 'DPC-invoice-091.pdf', 'Commercial invoice DPC/EXP/2026/091', ['Exporter: Deccan Precision Components, Pune', 'Consignee: Gulfline Supply Inc., Houston', 'Invoice No: DPC/EXP/2026/091', 'Invoice Date: 2026-12-01', 'HS Code: 73079190', 'Total packages: 24 crates', 'Gross weight: 18450 kg', 'Net weight: 17900 kg', 'Total invoice value (USD): 92500.00', 'Terms: CIF Houston']);
  const pl3 = await upload(deccan, s3.id, 'packing_list', 'DPC-packing-list-091.pdf', 'Packing list DPC/EXP/2026/091', ['Packing list for invoice DPC/EXP/2026/091', '24 crates, fumigated ISPM-15 pallets', 'HS Code: 73079190', 'Gross weight: 18450 kg', 'Net weight: 17900 kg', 'Container: MSKU7712345']);
  await confirmExtraction(deccan, inv3.id, { invoiceNo: 'DPC/EXP/2026/091', invoiceValue: 92500, currency: 'USD', grossWeightKg: 18450, netWeightKg: 17900, packages: 24, hsCode: '73079190' });
  await confirmExtraction(deccan, pl3.id, { grossWeightKg: 18450, netWeightKg: 17900, packages: 24, hsCode: '73079190', containerNo: 'MSKU7712345' });
  await upload(P.oceanic!, s3.id, 'shipping_instructions', 'SI-GL77120.pdf', 'Shipping instructions', ['Shipper: Deccan Precision Components', 'Consignee: Gulfline Supply Inc.', 'Notify: same as consignee', '1 x 20GP, 24 crates, 18450 kg']);
  const sb3 = await upload(P.swift!, s3.id, 'shipping_bill', 'SB-4471902.pdf', 'Shipping bill 4471902', ['Shipping bill No: 4471902', 'Port: INNSA', 'LEO granted', 'FOB value: USD 89,100']);
  await upload(deccan, s3.id, 'vgm_declaration', 'VGM-MSKU7712345.pdf', 'VGM declaration', ['Container MSKU7712345', 'Verified gross mass: 20680 kg (Method 1)', 'Weighbridge: Chakan, slip 88231']);
  await upload(P.bluewave!, s3.id, 'bill_of_lading', 'BL-BWCL-NSA-26-5512.pdf', 'Bill of lading BWCL/NSA/26/5512', ['B/L No: BWCLNSA265512', 'Vessel: MV Bluewave Aurora, voyage 612W', 'Port of loading: Nhava Sheva', 'Port of discharge: Houston', 'Shipped on board']);
  await upload(P.safecargo!, s3.id, 'insurance_certificate', 'INS-SC-889120.pdf', 'Marine insurance certificate', ['Policy SC/MAR/889120', 'ICC (A), 110% of CIF value', 'Voyage: Nhava Sheva to Houston']);
  await reviewDocument(deccan, sb3.id, 'approved', null);
  await reviewDocument(P.swift!, inv3.id, 'approved', null);
  const conv3 = await ensureShipmentConversation(s3);
  await postMessage(P.oceanic!, conv3.id, 'Booking confirmed on MV Bluewave Aurora 612W. SI cutoff is in 3 days – please share final packing list.', 'seed-s3-1');
  await postMessage(deccan, conv3.id, 'Packing list uploaded. 24 crates, 18,450 kg gross.', 'seed-s3-2');
  await postMessage(P.punecargo!, conv3.id, 'Container gated in at NSICT, gate slip attached in documents.', 'seed-s3-3');
  await postMessage(P.bluewave!, conv3.id, 'Vessel sailed. Draft B/L shared – please confirm within 24 h.', 'seed-s3-4');
  const q3 = await raiseQuery(P.swift!, s3.id, { subject: 'HS code for valve bodies', body: 'Customs asked whether the valve bodies are machined (8481) or forged blanks (7307). Please confirm.', ownerOrgId: deccan.orgId!, dueAt: at(-6 * D + 12 * H) });
  await replyQuery(deccan, q3.id, 'Forged blanks, not machined to final shape – 7307 9190 applies. Drawing attached in documents.');
  await resolveQuery(P.swift!, q3.id);
  const x3 = await raiseException(P.swift!, { shipmentId: s3.id, type: 'customs_query', severity: 'medium', title: 'Customs query on HS classification', description: 'Appraiser queried 7307 vs 8481 for valve bodies.', ownerOrgId: deccan.orgId! });
  await transitionException(deccan, x3.id, 'acknowledged', 'Sending drawings to the broker.');
  await transitionException(P.swift!, x3.id, 'resolved', 'Appraiser accepted 7307 after reviewing drawings; LEO granted.');
  const ho3 = await createHandover(P.punecargo!, s3.id, { toOrgId: P.bluewave!.orgId!, milestoneId: await milestoneId(s3.id, 'GATE_IN'), location: 'JNPT – NSICT gate 2', packages: 24, grossWeightKg: 18450, sealNo: 'BW-0091827', containerNo: 'MSKU7712345', condition: 'good', notes: 'Seal intact, photos at gate', photoDocumentIds: [] });
  await confirmHandover(P.bluewave!, ho3.id, { packagesReceived: 24, condition: 'good', note: 'Received under seal BW-0091827' });

  // ════ S4 · DELAYED – Kesar: grapes to Rotterdam, reefer; stuffing late, cutoffs close, documents disagree ════
  const s4 = await createShipment(kesar, shipmentCreateSchema.parse({
    title: 'Thompson seedless grapes – FreshFields, Rotterdam', mode: 'sea_fcl', incoterm: 'FOB', buyerName: 'FreshFields Import B.V.', buyerAddress: 'Marconistraat 22, 3029 AK Rotterdam, Netherlands', buyerEmail: 'import@freshfields.example',
    consigneeName: 'FreshFields Import B.V.', commodity: 'Fresh table grapes, Thompson seedless, 4.5 kg punnets', hsCode: '08061010', cargoType: 'reefer', hazardous: false, temperature: '-0.5 °C',
    originCity: 'Nashik', originState: 'Maharashtra', pickupAddress: 'Kesar Agro pack house, Pimpalgaon Baswant, Nashik', originPort: 'INNSA', destCountry: 'Netherlands', destPort: 'NLRTM Rotterdam', destCity: 'Rotterdam',
    packages: 4400, packageType: 'cartons', grossWeightKg: 21800, netWeightKg: 19800, volumeCbm: 58, containers: [{ type: '40RF', count: 1 }], invoiceValueMinor: toMinor(41500, 'USD'), invoiceCurrency: 'USD', paymentTerms: 'CAD',
    cargoReadyDate: at(-1 * D), etd: at(60 * H), eta: at(22 * D),
  }), { isDemo: true });
  for (const [prov, role] of [[P.nsconsol!, 'freight_forwarder'], [P.swift!, 'customs_broker'], [P.coldchain!, 'transporter'], [P.sahyadri!, 'inspection']] as const) await join(kesar, s4.id, prov, role);
  const s4roles = { freight_forwarder: P.nsconsol!, customs_broker: P.swift!, transporter: P.coldchain! };
  await transitionTask(P.coldchain!, (await partyTask(s4.id, P.coldchain!.orgId!, 'GATE_IN')).id, { to: 'accepted' });
  await complete(s4.id, kesar, s4roles, [['BOOKING_CONFIRMED', -4 * D], ['SI_SUBMITTED', -40 * H], ['EMPTY_PICKED', -20 * H, 'Reefer yard, Nhava Sheva']]);
  // the exporter's stuffing is late: the reefer genset tripped at the pack house
  const inv4 = await upload(kesar, s4.id, 'commercial_invoice', 'KAE-invoice-204.pdf', 'Commercial invoice KAE/26/204', ['Invoice No: KAE/26/204', 'Consignee: FreshFields Import B.V.', 'HS Code: 08061010', 'Total packages: 4400 cartons', 'Gross weight: 21800 kg', 'Net weight: 19800 kg', 'Total invoice value (USD): 41500.00']);
  const pl4 = await upload(kesar, s4.id, 'packing_list', 'KAE-packing-list-204.pdf', 'Packing list KAE/26/204', ['Packing list KAE/26/204', '4400 cartons on 20 pallets', 'HS Code: 08061010', 'Gross weight: 21450 kg', 'Net weight: 19800 kg']);
  await confirmExtraction(kesar, inv4.id, { invoiceNo: 'KAE/26/204', invoiceValue: 41500, currency: 'USD', grossWeightKg: 21800, netWeightKg: 19800, packages: 4400, hsCode: '08061010' });
  await confirmExtraction(kesar, pl4.id, { grossWeightKg: 21450, netWeightKg: 19800, packages: 4400, hsCode: '08061010' });
  await syncMismatchException(s4.id, kesar);
  const conv4 = await ensureShipmentConversation(s4);
  await postMessage(P.coldchain!, conv4.id, 'Reefer container MNBU3388190 delivered to the pack house, pre-cooled to -0.5 °C.', 'seed-s4-1');
  await postMessage(kesar, conv4.id, 'Genset tripped during pre-cooling, technician on the way. Stuffing will start late.', 'seed-s4-2');
  await postMessage(P.nsconsol!, conv4.id, 'VGM and gate-in cutoffs are tomorrow – please keep me posted, I can ask the line for a late gate-in.', 'seed-s4-3');
  await raiseException(P.coldchain!, { shipmentId: s4.id, type: 'delay', severity: 'high', title: 'Reefer genset fault at pack house', description: 'Genset tripped twice during pre-cooling. Replacement genset arriving in 4 hours.', ownerOrgId: P.coldchain!.orgId! });
  const q4 = await raiseQuery(P.swift!, s4.id, { subject: 'Phytosanitary certificate number', body: 'We need the PSC number and date from the Plant Quarantine office to file the shipping bill.', ownerOrgId: kesar.orgId!, dueAt: at(12 * H) });
  const sbTask = await partyTask(s4.id, P.swift!.orgId!, 'SB_FILED');
  await transitionTask(P.swift!, sbTask.id, { to: 'accepted' });
  await transitionTask(P.swift!, sbTask.id, { to: 'blocked', reason: 'Waiting for the phytosanitary certificate number', blockedOnType: 'query', blockedOnId: q4.id });
  // Information Gap Engine: two partners need the consignee address; the exporter is asked once
  await askInfo(P.swift!, s4.id, { fieldKey: 'consignee_address', question: 'Full consignee address for the shipping bill?' });
  await askInfo(P.nsconsol!, s4.id, { fieldKey: 'consignee_address', question: 'Consignee address for the B/L draft please.' });
  await createPromise(P.coldchain!, s4.id, { statement: 'Replacement genset at pack house', dueAt: at(4 * H) });

  // ════ S5 · DELIVERED – Deccan: urgent valve spares to New York by air ════
  const s5 = await createShipment(deccan, shipmentCreateSchema.parse({
    title: 'Urgent valve spares – Atlantic Valve Co., New York', mode: 'air', incoterm: 'FCA', buyerName: 'Atlantic Valve Co.', buyerAddress: '41-20 Vernon Blvd, Long Island City NY 11101, USA',
    commodity: 'Machined valve seats and stems', hsCode: '84819090', cargoType: 'engineering', hazardous: false,
    originCity: 'Pune', originState: 'Maharashtra', originPort: 'INBOM4', destCountry: 'United States', destPort: 'JFK New York', destCity: 'New York',
    packages: 6, packageType: 'crates', grossWeightKg: 420, netWeightKg: 380, volumeCbm: 1.8, containers: [], invoiceValueMinor: toMinor(18200, 'USD'), invoiceCurrency: 'USD', paymentTerms: 'Advance',
    cargoReadyDate: at(-14 * D), etd: at(-12 * D), eta: at(-11 * D),
  }), { isDemo: true });
  for (const [prov, role] of [[P.oceanic!, 'freight_forwarder'], [P.swift!, 'customs_broker'], [P.punecargo!, 'transporter']] as const) await join(deccan, s5.id, prov, role);
  await complete(s5.id, deccan, { freight_forwarder: P.oceanic!, customs_broker: P.swift!, transporter: P.punecargo! }, [
    ['BOOKING_CONFIRMED', -15 * D], ['CARGO_PICKED', -13 * D, 'Chakan'], ['TERMINAL_RECEIVED', -12 * D - 20 * H, 'Mumbai Air Cargo Complex'], ['SB_FILED', -12 * D - 18 * H], ['LEO_GRANTED', -12 * D - 12 * H],
    ['AWB_ISSUED', -12 * D - 10 * H], ['DEPARTED', -12 * D, 'BOM'], ['ARRIVED', -11 * D, 'JFK'], ['DELIVERED', -9 * D, 'Long Island City'],
  ]);
  await rateProvider(deccan, s5.id, { orgId: P.oceanic!.orgId!, rating: 5, onTime: true, comment: 'Got space on a full flight at short notice.' });
  await rateProvider(deccan, s5.id, { orgId: P.swift!.orgId!, rating: 5, onTime: true, comment: 'Same-day LEO.' });
  await rateProvider(deccan, s5.id, { orgId: P.punecargo!.orgId!, rating: 3, onTime: false, comment: 'Truck arrived 5 hours late for pickup.' });

  // ════ S6 · DELIVERED – Tiruppur: towels to Felixstowe ════
  const s6 = await createShipment(knit, shipmentCreateSchema.parse({
    title: 'Terry towels AW26 – Hartley Home, Felixstowe', mode: 'sea_fcl', incoterm: 'FOB', buyerName: 'Hartley Home Ltd', buyerAddress: 'Unit 4, Port of Felixstowe Rd, IP11 3SY, UK',
    commodity: 'Cotton terry towels', hsCode: '63026090', cargoType: 'textiles', hazardous: false,
    originCity: 'Tiruppur', originState: 'Tamil Nadu', originPort: 'INTUT', destCountry: 'United Kingdom', destPort: 'GBFXT Felixstowe', destCity: 'Felixstowe',
    packages: 620, packageType: 'cartons', grossWeightKg: 11800, netWeightKg: 11100, volumeCbm: 31, containers: [{ type: '20GP', count: 1 }], invoiceValueMinor: toMinor(38900, 'USD'), invoiceCurrency: 'USD', paymentTerms: 'CAD',
    cargoReadyDate: at(-40 * D), etd: at(-36 * D), eta: at(-10 * D),
  }), { isDemo: true });
  for (const [prov, role] of [[P.tuticorin!, 'freight_forwarder'], [P.coromandel!, 'customs_broker'], [P.kaveri!, 'transporter']] as const) await join(knit, s6.id, prov, role);
  await complete(s6.id, knit, { freight_forwarder: P.tuticorin!, customs_broker: P.coromandel!, transporter: P.kaveri! }, [
    ['BOOKING_CONFIRMED', -45 * D], ['EMPTY_PICKED', -41 * D, 'Tiruppur ICD'], ['STUFFED', -40 * D, 'Tiruppur factory'], ['SB_FILED', -39 * D - 12 * H], ['SI_SUBMITTED', -39 * D], ['VGM_SUBMITTED', -38 * D - 12 * H],
    ['GATE_IN', -38 * D, 'VOC Port Tuticorin'], ['LEO_GRANTED', -37 * D - 12 * H], ['LOADED', -36 * D - 8 * H], ['DEPARTED', -36 * D, 'Tuticorin'], ['BL_ISSUED', -35 * D], ['ARRIVED', -10 * D, 'Felixstowe'], ['DELIVERED', -7 * D, 'Felixstowe'],
  ]);
  await rateProvider(knit, s6.id, { orgId: P.tuticorin!.orgId!, rating: 4, onTime: true, comment: 'Good rates, transhipment added 3 days.' });
  await rateProvider(knit, s6.id, { orgId: P.coromandel!.orgId!, rating: 5, onTime: true });
  await rateProvider(knit, s6.id, { orgId: P.kaveri!.orgId!, rating: 5, onTime: true, comment: 'Reliable as always.' });

  // ════ S7 · ON THE ROAD – Kesar: onion flakes to Kathmandu via Raxaul; driver updates via link ════
  const s7 = await createShipment(kesar, shipmentCreateSchema.parse({
    title: 'Dehydrated onion flakes – Himal Foods, Kathmandu', mode: 'road', incoterm: 'DAP', buyerName: 'Himal Foods Pvt. Ltd.', buyerAddress: 'Balaju Industrial District, Kathmandu, Nepal',
    consigneeName: 'Himal Foods Pvt. Ltd.', consigneeAddress: 'Balaju Industrial District, Kathmandu, Nepal', commodity: 'Dehydrated white onion flakes', hsCode: '07122000', cargoType: 'agri', hazardous: false,
    originCity: 'Nashik', originState: 'Maharashtra', pickupAddress: 'Kesar Agro, Lasalgaon processing unit, Nashik', originPort: 'INRXL6', destCountry: 'Nepal', destCity: 'Kathmandu',
    packages: 500, packageType: 'bags', grossWeightKg: 10250, netWeightKg: 10000, volumeCbm: 40, containers: [], invoiceValueMinor: toMinor(1450000, 'INR'), invoiceCurrency: 'INR', paymentTerms: 'Advance',
    cargoReadyDate: at(-2 * D), etd: at(20 * H), eta: at(3 * D),
  }), { isDemo: true });
  for (const [prov, role] of [[P.himalaya!, 'transporter'], [P.raxaulcha!, 'customs_broker']] as const) await join(kesar, s7.id, prov, role);
  await complete(s7.id, kesar, { transporter: P.himalaya!, customs_broker: P.raxaulcha! }, [['BOOKING_CONFIRMED', -3 * D], ['TRUCK_LOADED', -2 * D, 'Lasalgaon'], ['EWAY_GENERATED', -2 * D + 2 * H], ['DISPATCHED', -2 * D + 4 * H, 'Lasalgaon']]);
  await upload(kesar, s7.id, 'eway_bill', 'EWB-3412-8890-1123.pdf', 'E-way bill 3412 8890 1123', ['E-way bill No: 3412 8890 1123', 'Vehicle: MH15 GV 4471', 'From: Nashik To: Raxaul LCS']);
  const borderTask = await partyTask(s7.id, P.himalaya!.orgId!, 'BORDER_ARRIVED');
  await transitionTask(P.himalaya!, borderTask.id, { to: 'accepted' });
  const driver = await createTaskLink(P.himalaya!, borderTask.id, { expiresInHours: 72, label: 'Driver Ramesh (MH15 GV 4471)' });
  const buyer = await createBuyerLink(kesar, s7.id, { expiresInHours: 24 * 7, label: 'Himal Foods' });
  await upload(P.himalaya!, s7.id, 'handover_photo', 'loading-lasalgaon.png', 'Loading photo – Lasalgaon', []);

  // cross-check that only the intended parties ended up on shipments
  const parties = await db().select({ n: shipmentParties.id }).from(shipmentParties);
  logger.info({ ms: Date.now() - t0, providers: PROVIDERS.length, exporters: EXPORTERS.length, shipments: 7, parties: parties.length }, 'demo data loaded');
  return {
    password: DEMO_PASSWORD,
    logins: { admin: 'admin@softlink.demo', exporters: EXPORTERS.map((e) => e.email), providers: PROVIDERS.map((p) => emailFor(p.key)) },
    driverLink: driver.url,
    buyerLink: buyer.url,
    shipments: { new: s1.ref, quoting: s2.ref, inTransit: s3.ref, delayed: s4.ref, delivered: [s5.ref, s6.ref], road: s7.ref },
    publicUrl: config.publicUrl,
  };
}
