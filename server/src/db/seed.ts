import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, get, insert, newId, now, run } from './index';
import { actorForUser, hashApiKey } from '../lib/auth';
import type { Actor } from '../lib/actor';
import { addParty, createShipment, reviewProvider, updateMilestone, type ShipmentInput } from '../modules/shipments/service';
import { generateTasksForParty, createTask, updateTask } from '../modules/tasks/service';
import { addDocument } from '../modules/documents/service';
import { acceptQuote, createRequest, submitQuote } from '../modules/requests/service';
import { ensureShipmentConversation, postMessage } from '../modules/messages/service';
import { API_SCOPES } from '../../../shared/constants';

export const DEMO_PASSWORD = 'demo1234';
export const DEMO_API_KEY = 'lck_demo_swift_customs_0000000000000001';
export const DEMO_GUEST_TOKEN = 'demo-transporter-link';

const DAY = 86_400_000;
const days = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

const hash = bcrypt.hashSync(DEMO_PASSWORD, 8);

function createOrgWithUser(o: {
  type: 'exporter' | 'provider' | 'admin';
  name: string;
  city: string;
  state: string;
  user: string;
  email: string;
  gstin?: string;
  iec?: string;
  phone?: string;
  description?: string;
  verification?: 'verified' | 'pending' | 'unverified';
}) {
  const orgId = newId('org');
  insert('organizations', {
    id: orgId,
    type: o.type,
    name: o.name,
    city: o.city,
    state: o.state,
    email: o.email,
    phone: o.phone ?? `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
    gstin: o.gstin ?? null,
    iec: o.iec ?? null,
    description: o.description ?? null,
    verification_status: o.verification ?? 'verified',
    verified_at: o.verification === 'verified' || !o.verification ? days(-200) : null,
    created_at: days(-365),
  });
  const userId = newId('usr');
  insert('users', {
    id: userId,
    org_id: orgId,
    name: o.user,
    email: o.email,
    password_hash: hash,
    role: o.type === 'admin' ? 'admin' : 'owner',
    created_at: days(-365),
  });
  return { orgId, userId };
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
  ports?: string[];
  states?: string[];
  certs?: string[];
  years: number;
  rating: number;
  ratingCount: number;
  onTime: number;
  response: number;
  jobs: number;
  fleet?: number;
  sqft?: number;
  priceIndex?: number;
  verification?: 'verified' | 'pending' | 'unverified';
  description: string;
}

const PROVIDERS: ProviderSeed[] = [
  { key: 'oceanic', name: 'Oceanic Freight Forwarders', city: 'Mumbai', state: 'Maharashtra', user: 'Rahul Mehta', categories: ['freight_forwarder'], modes: ['sea', 'air'], lanes: ['europe', 'north_america', 'middle_east', 'far_east'], cargo: ['general', 'hazardous', 'textiles', 'engineering', 'high_value'], ports: ['INNSA', 'INBOM'], states: ['Maharashtra', 'Gujarat'], certs: ['FIATA', 'IATA', 'AEO-LO', 'ISO 9001'], years: 18, rating: 4.7, ratingCount: 86, onTime: 0.95, response: 2, jobs: 1240, priceIndex: 1.05, description: 'Full-service NVOCC and forwarder with weekly consolidations from JNPT to Europe and the US East Coast.' },
  { key: 'coromandel', name: 'Coromandel Logistics', city: 'Chennai', state: 'Tamil Nadu', user: 'Lakshmi Narayanan', categories: ['freight_forwarder', 'customs_broker'], modes: ['sea', 'air'], lanes: ['europe', 'south_east_asia', 'north_america'], cargo: ['general', 'textiles', 'perishable', 'reefer'], ports: ['INMAA', 'INTUT'], states: ['Tamil Nadu', 'Karnataka', 'Kerala'], certs: ['FIATA', 'CHA License', 'AEO-T1'], years: 14, rating: 4.6, ratingCount: 64, onTime: 0.94, response: 3, jobs: 860, priceIndex: 0.97, description: 'Textile-cluster specialists serving Tiruppur, Coimbatore and Karur exporters through Chennai and Tuticorin.' },
  { key: 'swift', name: 'Swift Customs Brokers', city: 'Navi Mumbai', state: 'Maharashtra', user: 'Anil Kulkarni', categories: ['customs_broker'], modes: ['sea', 'air'], lanes: ['europe', 'north_america', 'middle_east', 'far_east', 'africa'], cargo: ['general', 'hazardous', 'pharma', 'engineering'], ports: ['INNSA', 'INBOM'], states: ['Maharashtra'], certs: ['CHA License', 'AEO-T2'], years: 22, rating: 4.8, ratingCount: 112, onTime: 0.97, response: 1.5, jobs: 2300, description: 'Licensed CHA at JNPT and Mumbai Air Cargo. ICEGATE-integrated shipping bill filing, RoDTEP and drawback.' },
  { key: 'chennaicha', name: 'Chennai Port Clearing Agency', city: 'Chennai', state: 'Tamil Nadu', user: 'Senthil Kumar', categories: ['customs_broker'], modes: ['sea', 'air'], lanes: ['europe', 'south_east_asia'], cargo: ['general', 'textiles', 'perishable', 'agri'], ports: ['INMAA'], states: ['Tamil Nadu'], certs: ['CHA License'], years: 9, rating: 4.3, ratingCount: 31, onTime: 0.9, response: 5, jobs: 410, priceIndex: 0.9, description: 'Customs clearance and documentation at Chennai port and air cargo complex.' },
  { key: 'kaveri', name: 'Kaveri Roadways', city: 'Tiruppur', state: 'Tamil Nadu', user: 'Murugan Pillai', categories: ['transporter'], modes: ['road'], lanes: ['saarc'], cargo: ['general', 'textiles'], ports: ['INMAA', 'INTUT', 'INCOK'], states: ['Tamil Nadu', 'Karnataka', 'Kerala'], certs: [], years: 11, rating: 4.5, ratingCount: 40, onTime: 0.93, response: 2, jobs: 980, fleet: 85, description: 'Container haulage from Tiruppur and Coimbatore to Chennai, Tuticorin and Kochi ports. GPS-tracked fleet.' },
  { key: 'western', name: 'Western Express Carriers', city: 'Bhiwandi', state: 'Maharashtra', user: 'Sanjay Patil', categories: ['transporter', 'warehouse'], modes: ['road'], lanes: [], cargo: ['general', 'engineering', 'hazardous', 'oversized'], ports: ['INNSA', 'INMUN'], states: ['Maharashtra', 'Gujarat', 'Madhya Pradesh'], certs: ['ISO 9001', 'DG Certified'], years: 16, rating: 4.4, ratingCount: 58, onTime: 0.91, response: 3, jobs: 1600, fleet: 220, sqft: 150000, description: 'Trailer and ODC transport to JNPT/Mundra plus 1.5 lakh sq ft bonded warehousing in Bhiwandi.' },
  { key: 'indonepal', name: 'Indo-Bangla Border Transport', city: 'Kolkata', state: 'West Bengal', user: 'Subhash Ghosh', categories: ['transporter'], modes: ['road'], lanes: ['saarc'], cargo: ['general', 'agri', 'engineering'], ports: ['INPTD', 'INRXL', 'INCCU'], states: ['West Bengal', 'Bihar'], certs: [], years: 12, rating: 4.2, ratingCount: 22, onTime: 0.88, response: 6, jobs: 300, fleet: 60, description: 'Cross-border trucking to Bangladesh (Petrapole) and Nepal (Raxaul) with in-house border clearance coordination.' },
  { key: 'bluewave', name: 'Bluewave Container Lines', city: 'Mumbai', state: 'Maharashtra', user: 'Farah Khan', categories: ['shipping_line'], modes: ['sea'], lanes: ['europe', 'north_america', 'middle_east', 'far_east', 'africa'], cargo: ['general', 'reefer', 'hazardous', 'textiles', 'engineering'], ports: ['INNSA', 'INMUN', 'INMAA'], states: [], certs: ['ISO 9001'], years: 30, rating: 4.5, ratingCount: 150, onTime: 0.9, response: 8, jobs: 5400, description: 'Mainline carrier with weekly services from Nhava Sheva, Mundra and Chennai to North Europe, USEC and the Gulf.' },
  { key: 'gulfstar', name: 'Gulf Star Shipping', city: 'Mundra', state: 'Gujarat', user: 'Imran Shaikh', categories: ['shipping_line'], modes: ['sea'], lanes: ['middle_east', 'africa'], cargo: ['general', 'agri'], ports: ['INMUN', 'INPAV'], states: [], certs: [], years: 12, rating: 4.1, ratingCount: 44, onTime: 0.86, response: 10, jobs: 1200, priceIndex: 0.88, description: 'Feeder services from Mundra and Pipavav to Jebel Ali, Sohar and East Africa.' },
  { key: 'skybridge', name: 'Skybridge Air Cargo', city: 'Delhi', state: 'Delhi', user: 'Kavita Arora', categories: ['freight_forwarder'], modes: ['air'], lanes: ['europe', 'north_america', 'middle_east', 'south_east_asia'], cargo: ['general', 'pharma', 'perishable', 'high_value', 'textiles'], ports: ['INDEL', 'INBOM'], states: ['Delhi', 'Haryana', 'Uttar Pradesh', 'Punjab'], certs: ['IATA', 'GDP (Pharma)'], years: 10, rating: 4.6, ratingCount: 51, onTime: 0.96, response: 1, jobs: 700, priceIndex: 1.1, description: 'IATA air freight agent at IGI Delhi with temperature-controlled pharma handling.' },
  { key: 'moradabadlog', name: 'Moradabad Export Logistics', city: 'Moradabad', state: 'Uttar Pradesh', user: 'Vikas Agarwal', categories: ['freight_forwarder', 'transporter'], modes: ['sea', 'road'], lanes: ['europe', 'north_america'], cargo: ['general', 'engineering', 'high_value'], ports: ['INTKD', 'INNSA', 'INMUN'], states: ['Uttar Pradesh', 'Delhi'], certs: ['MTO License'], years: 8, rating: 4.3, ratingCount: 19, onTime: 0.9, response: 4, jobs: 260, priceIndex: 0.95, description: 'Handicraft and brassware consolidation from Moradabad via ICD Tughlakabad and rail to JNPT/Mundra.' },
  { key: 'delhicha', name: 'Delhi ICD Clearing House', city: 'Delhi', state: 'Delhi', user: 'Pooja Sharma', categories: ['customs_broker'], modes: ['sea', 'air', 'road'], lanes: ['europe', 'north_america', 'middle_east'], cargo: ['general', 'engineering', 'high_value'], ports: ['INTKD', 'INDEL'], states: ['Delhi', 'Haryana', 'Uttar Pradesh'], certs: ['CHA License', 'AEO-T1'], years: 15, rating: 4.5, ratingCount: 38, onTime: 0.93, response: 3, jobs: 900, description: 'Customs brokerage at ICD Tughlakabad, Patparganj and IGI Air Cargo.' },
  { key: 'gujwh', name: 'Gujarat Warehousing & CFS', city: 'Ahmedabad', state: 'Gujarat', user: 'Hiren Desai', categories: ['warehouse'], modes: ['sea', 'road'], lanes: [], cargo: ['general', 'agri', 'hazardous'], ports: ['INMUN', 'INPAV'], states: ['Gujarat', 'Rajasthan'], certs: ['WDRA'], years: 13, rating: 4.4, ratingCount: 27, onTime: 0.92, response: 6, jobs: 450, sqft: 300000, description: 'Container freight station near Mundra and WDRA-registered agri warehousing.' },
  { key: 'safecargo', name: 'SafeCargo Insurance Brokers', city: 'Mumbai', state: 'Maharashtra', user: 'Meera Iyer', categories: ['insurance'], modes: ['sea', 'air', 'road'], lanes: ['europe', 'north_america', 'middle_east', 'far_east', 'south_east_asia', 'africa', 'saarc'], cargo: ['general', 'high_value', 'hazardous', 'pharma', 'textiles', 'engineering'], ports: [], states: [], certs: [], years: 20, rating: 4.6, ratingCount: 70, onTime: 0.98, response: 4, jobs: 3100, description: 'Marine cargo insurance - single transit and open covers, ICC (A) with claims support.' },
  { key: 'qualityfirst', name: 'QualityFirst Inspections', city: 'Delhi', state: 'Delhi', user: 'Arvind Rao', categories: ['inspection'], modes: [], lanes: ['europe', 'north_america'], cargo: ['general', 'textiles', 'engineering', 'agri'], ports: [], states: ['Delhi', 'Uttar Pradesh', 'Haryana', 'Rajasthan'], certs: ['ISO 9001'], years: 9, rating: 4.5, ratingCount: 33, onTime: 0.95, response: 6, jobs: 520, description: 'Pre-shipment inspection, AQL sampling and third-party certification for buyers in EU and US.' },
  { key: 'greenpack', name: 'GreenPack Fumigation', city: 'Chennai', state: 'Tamil Nadu', user: 'Revathi Subramanian', categories: ['packaging'], modes: [], lanes: [], cargo: ['general', 'agri', 'perishable', 'textiles'], ports: ['INMAA', 'INTUT'], states: ['Tamil Nadu'], certs: [], years: 7, rating: 4.2, ratingCount: 18, onTime: 0.94, response: 5, jobs: 380, description: 'ISPM-15 fumigation, export packing and phytosanitary support at Chennai and Tuticorin.' },
  { key: 'punecargo', name: 'Pune Cargo Movers', city: 'Pune', state: 'Maharashtra', user: 'Rohit Deshmukh', categories: ['transporter'], modes: ['road'], lanes: [], cargo: ['general', 'engineering', 'oversized'], ports: ['INNSA'], states: ['Maharashtra', 'Karnataka'], certs: [], years: 6, rating: 4.0, ratingCount: 12, onTime: 0.87, response: 5, jobs: 150, fleet: 45, verification: 'pending', description: 'Engineering goods haulage from Chakan and Ranjangaon industrial belts to JNPT.' },
  { key: 'deccan', name: 'Deccan Freight Solutions', city: 'Hyderabad', state: 'Telangana', user: 'Srinivas Reddy', categories: ['freight_forwarder'], modes: ['sea', 'air'], lanes: ['middle_east', 'south_east_asia', 'africa'], cargo: ['general', 'pharma'], ports: ['INMAA', 'INNSA'], states: ['Telangana', 'Andhra Pradesh'], certs: [], years: 5, rating: 3.9, ratingCount: 9, onTime: 0.85, response: 12, jobs: 90, priceIndex: 0.85, verification: 'unverified', description: 'Pharma and bulk drug forwarding from Hyderabad to the Gulf and Africa.' },
  { key: 'konkan', name: 'Konkan Customs Services', city: 'Navi Mumbai', state: 'Maharashtra', user: 'Prakash Sawant', categories: ['customs_broker'], modes: ['sea'], lanes: [], cargo: ['general', 'engineering'], ports: ['INNSA'], states: ['Maharashtra'], certs: ['CHA License'], years: 4, rating: 4.0, ratingCount: 7, onTime: 0.89, response: 8, jobs: 70, priceIndex: 0.82, verification: 'pending', description: 'Affordable CHA services for first-time MSME exporters at JNPT.' },
  { key: 'tuticorin', name: 'Tuticorin Shipping Agencies', city: 'Tuticorin', state: 'Tamil Nadu', user: 'Joseph Fernando', categories: ['freight_forwarder', 'shipping_line'], modes: ['sea'], lanes: ['south_east_asia', 'far_east', 'middle_east', 'europe'], cargo: ['general', 'agri', 'textiles'], ports: ['INTUT'], states: ['Tamil Nadu', 'Kerala'], certs: ['FIATA'], years: 12, rating: 4.3, ratingCount: 26, onTime: 0.9, response: 6, jobs: 640, description: 'Liner agency and forwarding at V.O. Chidambaranar Port, Tuticorin.' },
  { key: 'coldchain', name: 'ColdChain Express', city: 'Pune', state: 'Maharashtra', user: 'Aditi Joshi', categories: ['transporter', 'warehouse'], modes: ['road'], lanes: [], cargo: ['general', 'reefer', 'perishable', 'pharma'], ports: ['INNSA', 'INBOM'], states: ['Maharashtra', 'Gujarat', 'Karnataka'], certs: ['GDP (Pharma)'], years: 7, rating: 4.6, ratingCount: 21, onTime: 0.95, response: 2, jobs: 410, fleet: 40, sqft: 40000, description: 'Reefer trucks and GDP-compliant cold storage for pharma and perishables.' },
  { key: 'punjabhwy', name: 'Punjab Highway Logistics', city: 'Ludhiana', state: 'Punjab', user: 'Gurpreet Singh', categories: ['transporter'], modes: ['road'], lanes: [], cargo: ['general', 'textiles', 'engineering'], ports: ['INLDH', 'INTKD', 'INMUN'], states: ['Punjab', 'Haryana', 'Delhi'], certs: [], years: 15, rating: 4.3, ratingCount: 30, onTime: 0.9, response: 4, jobs: 1100, fleet: 120, description: 'Container and full-truck-load services from Ludhiana ICD to Mundra and Pipavav.' },
];

/** Minimal valid single-page PDF so demo documents open in a viewer. */
function pdf(title: string, lines: string[]) {
  const text = [title, '', ...lines].map((l, i) => `BT /F1 ${i === 0 ? 16 : 11} Tf 50 ${780 - i * 18} Td (${l.replace(/[()\\]/g, '')}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

function uploadDemoDoc(actor: Actor, shipmentId: string, docType: string, fileName: string, lines: string[], extra: Record<string, unknown> = {}) {
  const tmp = path.join(os.tmpdir(), `seed-${crypto.randomBytes(6).toString('hex')}.pdf`);
  fs.writeFileSync(tmp, pdf(fileName.replace(/\.pdf$/, '').replace(/_/g, ' '), lines));
  return addDocument(actor, shipmentId, { originalname: fileName, path: tmp, mimetype: 'application/pdf', size: fs.statSync(tmp).size }, { doc_type: docType, ...extra });
}

function done(actor: Actor, shipmentId: string, code: string, at: string, location?: string, note?: string) {
  updateMilestone(actor, shipmentId, code, { status: 'done', actual_at: at, location, note });
}

export function seedDemoData() {
  if (get('SELECT 1 FROM organizations LIMIT 1')) throw new Error('Database is not empty');
  const ts = now();

  // ---------- organisations ----------
  createOrgWithUser({ type: 'admin', name: 'LogiConnect Platform', city: 'Delhi', state: 'Delhi', user: 'Platform Admin', email: 'admin@logiconnect.in' });

  const shree = createOrgWithUser({ type: 'exporter', name: 'Shree Textiles Exports', city: 'Tiruppur', state: 'Tamil Nadu', user: 'Priya Raman', email: 'priya@shreetextiles.in', gstin: '33AAKCS1234M1Z2', iec: '0412003456', description: 'Knitwear and home linen manufacturer-exporter, 240 employees.' });
  const brass = createOrgWithUser({ type: 'exporter', name: 'Moradabad Brassware Co.', city: 'Moradabad', state: 'Uttar Pradesh', user: 'Arjun Verma', email: 'arjun@moradabadbrass.in', gstin: '09AAFCM5678K1Z9', iec: '0510009876', description: 'Handcrafted brass and metal home decor for EU and US retailers.' });
  const pune = createOrgWithUser({ type: 'exporter', name: 'Pune Precision Engineering', city: 'Pune', state: 'Maharashtra', user: 'Neha Kulkarni', email: 'neha@puneprecision.in', gstin: '27AACCP4321L1Z7', iec: '0315004321', description: 'CNC machined auto components exporter.', verification: 'pending' });

  const P: Record<string, { orgId: string; userId: string }> = {};
  for (const p of PROVIDERS) {
    const email = `ops@${p.key}.example.in`;
    P[p.key] = createOrgWithUser({ type: 'provider', name: p.name, city: p.city, state: p.state, user: p.user, email, gstin: `27AAB${p.key.slice(0, 5).toUpperCase().padEnd(5, 'X')}1Z1`, description: p.description, verification: p.verification });
    insert('provider_profiles', {
      org_id: P[p.key].orgId,
      categories: p.categories,
      modes: p.modes,
      trade_lanes: p.lanes,
      cargo_types: p.cargo,
      ports: p.ports ?? [],
      service_states: p.states ?? [],
      certifications: p.certs ?? [],
      years_in_business: p.years,
      fleet_size: p.fleet ?? null,
      warehouse_sqft: p.sqft ?? null,
      price_index: p.priceIndex ?? 1,
      rating: p.rating,
      rating_count: p.ratingCount,
      on_time_rate: p.onTime,
      avg_response_hours: p.response,
      completed_jobs: p.jobs,
      api_enabled: p.key === 'swift' ? 1 : 0,
    });
  }

  const A = (u: { userId: string }) => actorForUser(u.userId)!;
  const priya = A(shree);
  const arjun = A(brass);
  const neha = A(pune);
  const pa = (k: string) => A(P[k]);

  // ---------- Shipment 1: Shree Textiles → Hamburg, mid-way through origin operations ----------
  const s1 = createShipment(priya, {
    title: 'Knitted T-shirts for Nordic Apparel',
    mode: 'sea',
    incoterm: 'FOB',
    cargo_type: 'textiles',
    commodity: 'Cotton knitted T-shirts',
    hs_code: '610910',
    gross_weight_kg: 8200,
    volume_cbm: 56,
    packages: 410,
    container_type: '40HC',
    container_count: 1,
    cargo_value: 64000,
    currency: 'USD',
    origin_city: 'Tiruppur',
    origin_port: 'INMAA',
    destination_port: 'DEHAM',
    destination_country: 'Germany',
    consignee: 'Nordic Apparel GmbH, Hamburg',
    ready_date: days(-4),
    external_ref: 'PO-4471',
  } satisfies ShipmentInput);
  const s1Parties: [string, string][] = [['coromandel', 'freight_forwarder'], ['chennaicha', 'customs_broker'], ['kaveri', 'transporter'], ['bluewave', 'shipping_line']];
  for (const [k, role] of s1Parties) {
    addParty(priya, s1.id, P[k].orgId, role);
    generateTasksForParty(priya, s1.id, P[k].orgId, role);
  }
  uploadDemoDoc(priya, s1.id, 'commercial_invoice', 'Commercial_Invoice_INV-2026-118.pdf', ['Invoice INV-2026-118', 'Buyer: Nordic Apparel GmbH', '410 cartons cotton T-shirts', 'FOB Chennai USD 64,000']);
  uploadDemoDoc(priya, s1.id, 'packing_list', 'Packing_List_INV-2026-118.pdf', ['410 cartons, 8,200 kg gross, 56 CBM']);
  uploadDemoDoc(priya, s1.id, 'shipping_instructions', 'Shipping_Instructions_PO-4471.pdf', ['Consignee: Nordic Apparel GmbH', 'Notify: same', 'POL Chennai, POD Hamburg']);
  done(pa('coromandel'), s1.id, 'BOOKING_CONFIRMED', days(-8), 'Chennai', 'Booked on Bluewave CEX service, vessel MV Bluewave Aurora');
  uploadDemoDoc(pa('coromandel'), s1.id, 'booking_confirmation', 'Booking_Confirmation_BWCL884213.pdf', ['Booking BWCL884213', 'Vessel MV Bluewave Aurora V.112W', '1 x 40HC']);
  done(priya, s1.id, 'CARGO_READY', days(-4), 'Tiruppur factory');
  done(pa('kaveri'), s1.id, 'PICKED_UP', days(-3), 'Tiruppur', 'Container BWCU4471230 stuffed and sealed');
  done(pa('kaveri'), s1.id, 'GATE_IN', days(-1), 'Chennai port CFS');
  updateMilestone(pa('chennaicha'), s1.id, 'SHIPPING_BILL_FILED', { status: 'in_progress', note: 'Checklist shared with exporter for approval' });
  // Customs clearance is overdue - the scheduler will flag it as a delayed milestone exception.
  run(`UPDATE milestones SET planned_at = ? WHERE shipment_id = ? AND code = 'CUSTOMS_CLEARED'`, hours(-10), s1.id);
  // Vessel cut-off is close, so the missing shipping bill / B/L raise document exceptions.
  run(`UPDATE milestones SET planned_at = ? WHERE shipment_id = ? AND code = 'LOADED'`, hours(30), s1.id);
  run(`UPDATE milestones SET planned_at = ? WHERE shipment_id = ? AND code = 'DEPARTED'`, hours(40), s1.id);
  run(`UPDATE tasks SET due_at = ? WHERE shipment_id = ? AND milestone_code IN ('LOADED','DEPARTED')`, hours(30), s1.id);
  const cbTask = get<{ id: string }>(`SELECT id FROM tasks WHERE shipment_id = ? AND milestone_code = 'SHIPPING_BILL_FILED'`, s1.id)!;
  updateTask(pa('chennaicha'), cbTask.id, { status: 'in_progress' });
  const conv1 = ensureShipmentConversation(s1.id);
  postMessage(pa('coromandel'), conv1, { body: 'Booking confirmed on MV Bluewave Aurora, ETD Chennai in 3 days. Cut-off is Thursday 18:00.' });
  postMessage(priya, conv1, { body: 'Thanks Lakshmi. Kaveri has already gated in the container.' });
  postMessage(pa('chennaicha'), conv1, {
    body: 'Please confirm the HS code for the printed T-shirts - invoice shows 610910 but the packing list mentions 611420 for 30 cartons.',
    kind: 'query',
    refType: 'milestone',
    refId: 'SHIPPING_BILL_FILED',
  });

  // ---------- Shipment 2: Shree Textiles home linen to the US - planning, forwarder awarded through a quote ----------
  const r1 = createRequest(priya, {
    category: 'freight_forwarder',
    title: 'FCL 20GP Tuticorin → New York, home linen',
    description: 'Monthly volume possible. Need door pickup in Tiruppur, FOB terms.',
    mode: 'sea',
    cargo_type: 'textiles',
    commodity: 'Cotton bed linen and towels',
    origin_city: 'Tiruppur',
    origin_port: 'INTUT',
    destination_port: 'USNYC',
    destination_country: 'United States',
    gross_weight_kg: 9500,
    volume_cbm: 30,
    container_type: '20GP',
    container_count: 1,
    needed_by: days(10),
    invite_provider_ids: [P.coromandel.orgId, P.tuticorin.orgId, P.oceanic.orgId],
  });
  const q1 = submitQuote(pa('coromandel'), r1.request.id, { amount: 168000, currency: 'INR', transit_days: 32, valid_until: days(12), line_items: [{ description: 'Ocean freight', amount: 132000 }, { description: 'THC & documentation', amount: 21000 }, { description: 'Inland haulage Tiruppur-Tuticorin', amount: 15000 }], terms: 'Rates subject to GRI. Free time 14 days at destination.' });
  submitQuote(pa('tuticorin'), r1.request.id, { amount: 154500, currency: 'INR', transit_days: 38, valid_until: days(7), line_items: [{ description: 'Ocean freight (via Colombo)', amount: 129500 }, { description: 'Local charges', amount: 25000 }], terms: 'Transhipment at Colombo.' });
  const award = acceptQuote(priya, q1.id);
  const s2 = award.shipmentId;
  run(`UPDATE shipments SET title = 'Home linen for Brooklyn Home Co.', external_ref = 'PO-4502', consignee = 'Brooklyn Home Co., NY', cargo_value = 41000 WHERE id = ?`, s2);
  updateTask(pa('coromandel'), get<{ id: string }>(`SELECT id FROM tasks WHERE shipment_id = ? AND milestone_code = 'BOOKING_CONFIRMED'`, s2)!.id, { status: 'acknowledged' });
  // Customs request for shipment 2 - open, with quotes to compare
  const r2 = createRequest(priya, {
    category: 'customs_broker',
    title: 'Customs clearance at Tuticorin for home linen FCL',
    shipment_id: s2,
    needed_by: days(9),
    invite_provider_ids: [P.chennaicha.orgId, P.coromandel.orgId, P.tuticorin.orgId],
    visibility: 'open',
  });
  submitQuote(pa('chennaicha'), r2.request.id, { amount: 9500, currency: 'INR', transit_days: 1, valid_until: hours(20), line_items: [{ description: 'Shipping bill filing & clearance', amount: 7500 }, { description: 'Examination handling', amount: 2000 }] });
  submitQuote(pa('coromandel'), r2.request.id, { amount: 11000, currency: 'INR', transit_days: 1, valid_until: days(5), terms: 'Includes RoDTEP claim filing' });

  // ---------- Shipment 3: Shree Textiles air shipment to Dubai - delivered, rated ----------
  const s3 = createShipment(priya, {
    title: 'Sample garments for Al Noor Trading',
    mode: 'air',
    cargo_type: 'textiles',
    commodity: 'Ladies kurtis (samples)',
    gross_weight_kg: 140,
    volume_cbm: 0.9,
    packages: 6,
    cargo_value: 3200,
    currency: 'USD',
    origin_city: 'Tiruppur',
    origin_port: 'INBLR',
    destination_port: 'AEDXB',
    destination_country: 'United Arab Emirates',
    consignee: 'Al Noor Trading LLC',
    ready_date: days(-25),
  });
  addParty(priya, s3.id, P.skybridge.orgId, 'freight_forwarder');
  addParty(priya, s3.id, P.chennaicha.orgId, 'customs_broker');
  addParty(priya, s3.id, P.kaveri.orgId, 'transporter');
  const s3Owner: Record<string, Actor> = { freight_forwarder: pa('skybridge'), customs_broker: pa('chennaicha'), transporter: pa('kaveri'), exporter: priya };
  for (const m of db.prepare('SELECT code, owner_role, planned_at FROM milestones WHERE shipment_id = ? ORDER BY seq').all(s3.id) as { code: string; owner_role: string; planned_at: string }[]) {
    done(s3Owner[m.owner_role] ?? priya, s3.id, m.code, m.planned_at);
  }
  uploadDemoDoc(priya, s3.id, 'commercial_invoice', 'Invoice_Samples_AlNoor.pdf', ['Samples - no commercial value']);
  uploadDemoDoc(pa('skybridge'), s3.id, 'airway_bill', 'AWB_176-88213344.pdf', ['MAWB 176-88213344', 'BLR-DXB EK 567']);
  reviewProvider(priya, s3.id, { provider_org_id: P.skybridge.orgId, rating: 5, on_time: true, comment: 'Delivered a day early, great communication.' });
  reviewProvider(priya, s3.id, { provider_org_id: P.kaveri.orgId, rating: 4, on_time: true, comment: 'Reliable pickup.' });

  // ---------- Shipment 4: Moradabad brassware to UK - in transit ----------
  const s4 = createShipment(arjun, {
    title: 'Brass planters for Harrow Home Ltd',
    mode: 'sea',
    incoterm: 'CIF',
    cargo_type: 'high_value',
    commodity: 'Brass and copper decorative planters',
    hs_code: '741999',
    gross_weight_kg: 6400,
    volume_cbm: 33,
    packages: 520,
    container_type: '20GP',
    container_count: 1,
    cargo_value: 52000,
    currency: 'GBP',
    origin_city: 'Moradabad',
    origin_port: 'INNSA',
    destination_port: 'GBFXT',
    destination_country: 'United Kingdom',
    consignee: 'Harrow Home Ltd',
    ready_date: days(-12),
  });
  for (const [k, role] of [['moradabadlog', 'freight_forwarder'], ['swift', 'customs_broker'], ['moradabadlog', 'transporter'], ['bluewave', 'shipping_line'], ['safecargo', 'insurance']] as [string, string][]) {
    addParty(arjun, s4.id, P[k].orgId, role);
    generateTasksForParty(arjun, s4.id, P[k].orgId, role);
  }
  const s4Owner: Record<string, Actor> = { freight_forwarder: pa('moradabadlog'), customs_broker: pa('swift'), transporter: pa('moradabadlog'), shipping_line: pa('bluewave'), exporter: arjun };
  for (const code of ['BOOKING_CONFIRMED', 'CARGO_READY', 'PICKED_UP', 'GATE_IN', 'SHIPPING_BILL_FILED', 'CUSTOMS_CLEARED', 'LOADED', 'DEPARTED', 'BL_ISSUED']) {
    const m = get<{ owner_role: string; planned_at: string }>('SELECT owner_role, planned_at FROM milestones WHERE shipment_id = ? AND code = ?', s4.id, code)!;
    done(s4Owner[m.owner_role] ?? arjun, s4.id, code, m.planned_at, code === 'DEPARTED' ? 'Nhava Sheva' : undefined);
  }
  uploadDemoDoc(arjun, s4.id, 'commercial_invoice', 'Invoice_MBC-2211.pdf', ['Invoice MBC-2211', 'CIF Felixstowe GBP 52,000']);
  uploadDemoDoc(arjun, s4.id, 'packing_list', 'PackingList_MBC-2211.pdf', ['520 cartons']);
  uploadDemoDoc(arjun, s4.id, 'shipping_instructions', 'SI_MBC-2211.pdf', ['Consignee Harrow Home Ltd']);
  uploadDemoDoc(pa('moradabadlog'), s4.id, 'booking_confirmation', 'Booking_BWCL771020.pdf', ['Booking BWCL771020']);
  uploadDemoDoc(pa('swift'), s4.id, 'shipping_bill', 'Shipping_Bill_8812345.pdf', ['SB No 8812345', 'LEO granted']);
  uploadDemoDoc(pa('bluewave'), s4.id, 'bill_of_lading', 'Draft_BL_BWCL771020.pdf', ['DRAFT B/L BWCL771020'], { visibility: 'restricted', share_with: [P.moradabadlog.orgId] });
  uploadDemoDoc(pa('safecargo'), s4.id, 'insurance_certificate', 'Marine_Insurance_MC-55120.pdf', ['ICC (A) cover GBP 57,200'], { visibility: 'restricted', share_with: [] });
  run(`UPDATE documents SET status = 'approved' WHERE shipment_id = ? AND doc_type IN ('shipping_bill','booking_confirmation')`, s4.id);

  // Freight request for Moradabad - open with 3 quotes, ready for the exporter to award.
  const r3 = createRequest(arjun, {
    category: 'freight_forwarder',
    title: 'LCL 12 CBM brass lamps Delhi ICD → Rotterdam',
    description: 'Fragile, needs palletisation. Prefer weekly consol.',
    mode: 'sea',
    cargo_type: 'high_value',
    commodity: 'Brass table lamps',
    origin_city: 'Moradabad',
    origin_port: 'INTKD',
    destination_port: 'NLRTM',
    destination_country: 'Netherlands',
    gross_weight_kg: 2100,
    volume_cbm: 12,
    container_type: 'LCL',
    needed_by: days(14),
    auto_invite_top: 4,
  });
  submitQuote(pa('oceanic'), r3.request.id, { amount: 1450, currency: 'USD', transit_days: 34, valid_until: days(10), line_items: [{ description: 'LCL ocean freight 12 CBM', amount: 960 }, { description: 'Origin CFS & palletisation', amount: 310 }, { description: 'Documentation', amount: 180 }] });
  submitQuote(pa('moradabadlog'), r3.request.id, { amount: 1320, currency: 'USD', transit_days: 36, valid_until: days(6), terms: 'Pickup from Moradabad included' });

  // ---------- Shipment 5: Pune engineering goods by road to Bangladesh ----------
  const s5 = createShipment(neha, {
    title: 'CNC brackets for Dhaka Motors',
    mode: 'road',
    cargo_type: 'engineering',
    commodity: 'Machined steel brackets',
    hs_code: '870899',
    gross_weight_kg: 11000,
    packages: 22,
    container_type: 'FTL',
    container_count: 1,
    cargo_value: 38000,
    currency: 'USD',
    origin_city: 'Pune',
    origin_port: 'INPTD',
    destination_country: 'Bangladesh',
    consignee: 'Dhaka Motors Ltd',
    ready_date: days(1),
  });
  addParty(neha, s5.id, P.indonepal.orgId, 'transporter');
  generateTasksForParty(neha, s5.id, P.indonepal.orgId, 'transporter');
  addParty(neha, s5.id, P.delhicha.orgId, 'customs_broker');
  generateTasksForParty(neha, s5.id, P.delhicha.orgId, 'customs_broker');
  done(pa('indonepal'), s5.id, 'BOOKING_CONFIRMED', days(-1), 'Kolkata', 'Truck WB-23-C-4410 allotted');
  createTask(neha, s5.id, {
    title: 'Arrange pre-shipment inspection for Dhaka Motors',
    description: 'Buyer requires third-party dimensional inspection report before dispatch.',
    category: 'inspection',
    assignee_org_id: P.qualityfirst.orgId,
    priority: 'high',
    due_at: hours(20),
  });
  uploadDemoDoc(neha, s5.id, 'commercial_invoice', 'Invoice_PPE-0091.pdf', ['Invoice PPE-0091']);
  // Secure link so the border transporter can update without logging in (demo token).
  const tTask = get<{ id: string }>(`SELECT id FROM tasks WHERE shipment_id = ? AND milestone_code = 'PICKED_UP'`, s5.id)!;
  insert('guest_links', {
    id: newId('gst'),
    token_hash: crypto.createHash('sha256').update(DEMO_GUEST_TOKEN).digest('hex'),
    task_id: tTask.id,
    shipment_id: s5.id,
    org_id: P.indonepal.orgId,
    contact_label: 'Driver - Bablu (+91 98300 11223)',
    created_by_label: neha.label,
    created_at: ts,
    expires_at: days(30),
  });

  // ---------- Integrations: API key for Swift Customs' ICEGATE-connected system ----------
  insert('api_keys', {
    id: newId('key'),
    org_id: P.swift.orgId,
    name: 'Swift CHA software (demo)',
    prefix: DEMO_API_KEY.slice(0, 12),
    key_hash: hashApiKey(DEMO_API_KEY),
    scopes: [...API_SCOPES],
    created_by: 'seed',
    created_at: ts,
  });

  console.log('[seed] demo data ready. Logins (password: demo1234):');
  console.log('        exporter  priya@shreetextiles.in | arjun@moradabadbrass.in | neha@puneprecision.in');
  console.log('        provider  ops@coromandel.example.in | ops@swift.example.in | ops@kaveri.example.in | ops@oceanic.example.in');
  console.log('        admin     admin@logiconnect.in');
}
