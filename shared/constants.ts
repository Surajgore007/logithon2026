/**
 * Shared domain vocabulary used by both the server and the client.
 * Keep this file dependency-free so it can be imported from anywhere.
 */

export type OrgType = 'exporter' | 'provider' | 'admin';

export const SERVICE_CATEGORIES = [
  { id: 'freight_forwarder', label: 'Freight Forwarder', short: 'Forwarder' },
  { id: 'customs_broker', label: 'Customs Broker (CHA)', short: 'Customs' },
  { id: 'transporter', label: 'Transporter', short: 'Transport' },
  { id: 'shipping_line', label: 'Shipping Line / Carrier', short: 'Carrier' },
  { id: 'warehouse', label: 'Warehouse / CFS', short: 'Warehouse' },
  { id: 'insurance', label: 'Cargo Insurance', short: 'Insurance' },
  { id: 'inspection', label: 'Inspection & Certification', short: 'Inspection' },
  { id: 'packaging', label: 'Packaging & Fumigation', short: 'Packaging' },
] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number]['id'];
export const CATEGORY_IDS = SERVICE_CATEGORIES.map((c) => c.id) as ServiceCategory[];
export const categoryLabel = (id: string) => SERVICE_CATEGORIES.find((c) => c.id === id)?.label ?? id;

/** A party role on a shipment is either the exporter itself or a service category. */
export type PartyRole = ServiceCategory | 'exporter';

export const MODES = [
  { id: 'sea', label: 'Sea Freight' },
  { id: 'air', label: 'Air Freight' },
  { id: 'road', label: 'Road (Cross-border)' },
] as const;
export type Mode = (typeof MODES)[number]['id'];

export const CARGO_TYPES = [
  { id: 'general', label: 'General Cargo' },
  { id: 'hazardous', label: 'Hazardous (DG)' },
  { id: 'reefer', label: 'Reefer / Temperature Controlled' },
  { id: 'perishable', label: 'Perishables' },
  { id: 'pharma', label: 'Pharmaceuticals' },
  { id: 'oversized', label: 'Oversized / ODC' },
  { id: 'high_value', label: 'High Value' },
  { id: 'textiles', label: 'Textiles & Garments' },
  { id: 'engineering', label: 'Engineering Goods' },
  { id: 'agri', label: 'Agri Commodities' },
] as const;
export type CargoType = (typeof CARGO_TYPES)[number]['id'];
export const cargoLabel = (id: string) => CARGO_TYPES.find((c) => c.id === id)?.label ?? id;

export const INCOTERMS = ['EXW', 'FCA', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DDP'] as const;
export const CONTAINER_TYPES = ['20GP', '40GP', '40HC', '20RF', '40RF', 'LCL', 'ULD', 'FTL', 'PTL'] as const;

export const TRADE_LANES = [
  { id: 'europe', label: 'Europe' },
  { id: 'north_america', label: 'North America' },
  { id: 'middle_east', label: 'Middle East' },
  { id: 'south_east_asia', label: 'South East Asia' },
  { id: 'far_east', label: 'Far East' },
  { id: 'africa', label: 'Africa' },
  { id: 'south_america', label: 'South America' },
  { id: 'oceania', label: 'Oceania' },
  { id: 'saarc', label: 'SAARC (Neighbours)' },
  { id: 'cis', label: 'CIS / Central Asia' },
] as const;
export type TradeLane = (typeof TRADE_LANES)[number]['id'];
export const laneLabel = (id: string) => TRADE_LANES.find((l) => l.id === id)?.label ?? id;

export const COUNTRY_LANE: Record<string, TradeLane> = {
  Germany: 'europe', France: 'europe', 'United Kingdom': 'europe', Netherlands: 'europe', Italy: 'europe',
  Spain: 'europe', Belgium: 'europe', Poland: 'europe', Sweden: 'europe', Denmark: 'europe', Ireland: 'europe',
  'United States': 'north_america', Canada: 'north_america', Mexico: 'north_america',
  'United Arab Emirates': 'middle_east', 'Saudi Arabia': 'middle_east', Qatar: 'middle_east', Oman: 'middle_east',
  Kuwait: 'middle_east', Bahrain: 'middle_east', Israel: 'middle_east', Turkey: 'middle_east',
  Singapore: 'south_east_asia', Malaysia: 'south_east_asia', Thailand: 'south_east_asia', Vietnam: 'south_east_asia',
  Indonesia: 'south_east_asia', Philippines: 'south_east_asia',
  China: 'far_east', Japan: 'far_east', 'South Korea': 'far_east', 'Hong Kong': 'far_east', Taiwan: 'far_east',
  'South Africa': 'africa', Kenya: 'africa', Nigeria: 'africa', Egypt: 'africa', Tanzania: 'africa', Ghana: 'africa',
  Brazil: 'south_america', Chile: 'south_america', Argentina: 'south_america', Colombia: 'south_america', Peru: 'south_america',
  Australia: 'oceania', 'New Zealand': 'oceania',
  Nepal: 'saarc', Bangladesh: 'saarc', Bhutan: 'saarc', 'Sri Lanka': 'saarc', Maldives: 'saarc',
  Russia: 'cis', Kazakhstan: 'cis', Uzbekistan: 'cis',
};
export const COUNTRIES = Object.keys(COUNTRY_LANE).sort();
export const laneForCountry = (country?: string | null): TradeLane | null =>
  (country && COUNTRY_LANE[country]) || null;

export const INDIAN_PORTS = [
  { code: 'INNSA', name: 'Nhava Sheva (JNPT)', city: 'Navi Mumbai', kind: 'sea' },
  { code: 'INMUN', name: 'Mundra', city: 'Mundra', kind: 'sea' },
  { code: 'INMAA', name: 'Chennai', city: 'Chennai', kind: 'sea' },
  { code: 'INCCU', name: 'Kolkata', city: 'Kolkata', kind: 'sea' },
  { code: 'INCOK', name: 'Kochi', city: 'Kochi', kind: 'sea' },
  { code: 'INTUT', name: 'Tuticorin', city: 'Tuticorin', kind: 'sea' },
  { code: 'INVTZ', name: 'Visakhapatnam', city: 'Visakhapatnam', kind: 'sea' },
  { code: 'INPAV', name: 'Pipavav', city: 'Pipavav', kind: 'sea' },
  { code: 'INDEL', name: 'Delhi Air Cargo', city: 'Delhi', kind: 'air' },
  { code: 'INBOM', name: 'Mumbai Air Cargo', city: 'Mumbai', kind: 'air' },
  { code: 'INBLR', name: 'Bengaluru Air Cargo', city: 'Bengaluru', kind: 'air' },
  { code: 'INTKD', name: 'ICD Tughlakabad', city: 'Delhi', kind: 'icd' },
  { code: 'INLDH', name: 'ICD Ludhiana', city: 'Ludhiana', kind: 'icd' },
  { code: 'INRXL', name: 'Raxaul LCS (Nepal border)', city: 'Raxaul', kind: 'land' },
  { code: 'INPTD', name: 'Petrapole ICP (Bangladesh border)', city: 'Petrapole', kind: 'land' },
] as const;

/** Approximate coordinates of Indian logistics hubs - used by the matching engine for proximity scoring. */
export const CITY_COORDS: Record<string, [number, number]> = {
  Mumbai: [19.076, 72.8777], 'Navi Mumbai': [19.033, 73.0297], Pune: [18.5204, 73.8567], Nagpur: [21.1458, 79.0882],
  Delhi: [28.7041, 77.1025], Gurugram: [28.4595, 77.0266], Noida: [28.5355, 77.391], Ludhiana: [30.901, 75.8573],
  Jaipur: [26.9124, 75.7873], Kanpur: [26.4499, 80.3319], Moradabad: [28.8386, 78.7733], Agra: [27.1767, 78.0081],
  Ahmedabad: [23.0225, 72.5714], Surat: [21.1702, 72.8311], Vadodara: [22.3072, 73.1812], Rajkot: [22.3039, 70.8022],
  Mundra: [22.8394, 69.7219], Pipavav: [20.9, 71.5], Kandla: [23.0333, 70.2167],
  Chennai: [13.0827, 80.2707], Coimbatore: [11.0168, 76.9558], Tiruppur: [11.1085, 77.3411], Tuticorin: [8.7642, 78.1348],
  Bengaluru: [12.9716, 77.5946], Hyderabad: [17.385, 78.4867], Kochi: [9.9312, 76.2673], Visakhapatnam: [17.6868, 83.2185],
  Kolkata: [22.5726, 88.3639], Raxaul: [26.9833, 84.85], Petrapole: [23.0333, 88.8833], Indore: [22.7196, 75.8577],
  Panipat: [29.3909, 76.9635], Bhiwandi: [19.2813, 73.0483],
};
export const CITIES = Object.keys(CITY_COORDS).sort();

export const INDIAN_STATES = [
  'Maharashtra', 'Gujarat', 'Delhi', 'Haryana', 'Punjab', 'Rajasthan', 'Uttar Pradesh', 'Tamil Nadu', 'Karnataka',
  'Telangana', 'Kerala', 'Andhra Pradesh', 'West Bengal', 'Bihar', 'Madhya Pradesh',
] as const;

export const DOCUMENT_TYPES = [
  { id: 'commercial_invoice', label: 'Commercial Invoice' },
  { id: 'packing_list', label: 'Packing List' },
  { id: 'purchase_order', label: 'Purchase Order' },
  { id: 'shipping_instructions', label: 'Shipping Instructions' },
  { id: 'booking_confirmation', label: 'Booking Confirmation' },
  { id: 'shipping_bill', label: 'Shipping Bill' },
  { id: 'bill_of_lading', label: 'Bill of Lading' },
  { id: 'airway_bill', label: 'Air Waybill' },
  { id: 'lorry_receipt', label: 'Lorry Receipt (LR) / CMR' },
  { id: 'eway_bill', label: 'E-Way Bill' },
  { id: 'certificate_of_origin', label: 'Certificate of Origin' },
  { id: 'insurance_certificate', label: 'Insurance Certificate' },
  { id: 'inspection_certificate', label: 'Inspection Certificate' },
  { id: 'phytosanitary', label: 'Phytosanitary Certificate' },
  { id: 'fumigation_certificate', label: 'Fumigation Certificate' },
  { id: 'msds', label: 'MSDS / DG Declaration' },
  { id: 'letter_of_credit', label: 'Letter of Credit' },
  { id: 'warehouse_receipt', label: 'Warehouse Receipt' },
  { id: 'other', label: 'Other' },
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number]['id'];
export const docTypeLabel = (id: string) => DOCUMENT_TYPES.find((d) => d.id === id)?.label ?? id;

/** Which documents a shipment needs, who is responsible for producing them, per mode. */
export const REQUIRED_DOCUMENTS: Record<Mode, { type: DocumentType; responsible: PartyRole }[]> = {
  sea: [
    { type: 'commercial_invoice', responsible: 'exporter' },
    { type: 'packing_list', responsible: 'exporter' },
    { type: 'shipping_instructions', responsible: 'exporter' },
    { type: 'booking_confirmation', responsible: 'freight_forwarder' },
    { type: 'shipping_bill', responsible: 'customs_broker' },
    { type: 'bill_of_lading', responsible: 'shipping_line' },
  ],
  air: [
    { type: 'commercial_invoice', responsible: 'exporter' },
    { type: 'packing_list', responsible: 'exporter' },
    { type: 'shipping_instructions', responsible: 'exporter' },
    { type: 'shipping_bill', responsible: 'customs_broker' },
    { type: 'airway_bill', responsible: 'freight_forwarder' },
  ],
  road: [
    { type: 'commercial_invoice', responsible: 'exporter' },
    { type: 'packing_list', responsible: 'exporter' },
    { type: 'eway_bill', responsible: 'exporter' },
    { type: 'lorry_receipt', responsible: 'transporter' },
    { type: 'shipping_bill', responsible: 'customs_broker' },
  ],
};

export interface MilestoneTemplate {
  code: string;
  label: string;
  owner: PartyRole;
  /** planned offset in days relative to the cargo-ready date */
  offsetDays: number;
  /** reaching this milestone means the cargo has left the origin country */
  departure?: boolean;
  /** reaching this milestone means the shipment is complete */
  final?: boolean;
}

export const MILESTONE_TEMPLATES: Record<Mode, MilestoneTemplate[]> = {
  sea: [
    { code: 'BOOKING_CONFIRMED', label: 'Booking confirmed', owner: 'freight_forwarder', offsetDays: -5 },
    { code: 'CARGO_READY', label: 'Cargo ready at factory', owner: 'exporter', offsetDays: 0 },
    { code: 'PICKED_UP', label: 'Cargo picked up / container stuffed', owner: 'transporter', offsetDays: 1 },
    { code: 'GATE_IN', label: 'Gate-in at port / CFS', owner: 'transporter', offsetDays: 3 },
    { code: 'SHIPPING_BILL_FILED', label: 'Shipping bill filed', owner: 'customs_broker', offsetDays: 3 },
    { code: 'CUSTOMS_CLEARED', label: 'Customs cleared (LEO)', owner: 'customs_broker', offsetDays: 4 },
    { code: 'LOADED', label: 'Loaded on vessel', owner: 'shipping_line', offsetDays: 6 },
    { code: 'DEPARTED', label: 'Vessel departed', owner: 'shipping_line', offsetDays: 7, departure: true },
    { code: 'BL_ISSUED', label: 'Bill of lading issued', owner: 'shipping_line', offsetDays: 8 },
    { code: 'ARRIVED', label: 'Arrived at destination port', owner: 'freight_forwarder', offsetDays: 30 },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'freight_forwarder', offsetDays: 33, final: true },
  ],
  air: [
    { code: 'BOOKING_CONFIRMED', label: 'Booking confirmed', owner: 'freight_forwarder', offsetDays: -2 },
    { code: 'CARGO_READY', label: 'Cargo ready at factory', owner: 'exporter', offsetDays: 0 },
    { code: 'PICKED_UP', label: 'Cargo picked up', owner: 'transporter', offsetDays: 0 },
    { code: 'TERMINAL_RECEIVED', label: 'Received at air cargo terminal', owner: 'transporter', offsetDays: 1 },
    { code: 'SHIPPING_BILL_FILED', label: 'Shipping bill filed', owner: 'customs_broker', offsetDays: 1 },
    { code: 'CUSTOMS_CLEARED', label: 'Customs cleared (LEO)', owner: 'customs_broker', offsetDays: 1 },
    { code: 'AWB_ISSUED', label: 'Air waybill issued', owner: 'freight_forwarder', offsetDays: 2 },
    { code: 'DEPARTED', label: 'Flight departed', owner: 'freight_forwarder', offsetDays: 2, departure: true },
    { code: 'ARRIVED', label: 'Arrived at destination airport', owner: 'freight_forwarder', offsetDays: 3 },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'freight_forwarder', offsetDays: 5, final: true },
  ],
  road: [
    { code: 'BOOKING_CONFIRMED', label: 'Truck booking confirmed', owner: 'transporter', offsetDays: -2 },
    { code: 'CARGO_READY', label: 'Cargo ready at factory', owner: 'exporter', offsetDays: 0 },
    { code: 'PICKED_UP', label: 'Cargo loaded on truck', owner: 'transporter', offsetDays: 0 },
    { code: 'SHIPPING_BILL_FILED', label: 'Shipping bill filed', owner: 'customs_broker', offsetDays: 2 },
    { code: 'BORDER_CLEARED', label: 'Border customs cleared', owner: 'customs_broker', offsetDays: 3 },
    { code: 'DEPARTED', label: 'Crossed border', owner: 'transporter', offsetDays: 3, departure: true },
    { code: 'DELIVERED', label: 'Delivered to consignee', owner: 'transporter', offsetDays: 5, final: true },
  ],
};

export const SHIPMENT_STATUSES = ['planning', 'in_progress', 'in_transit', 'delivered', 'cancelled'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const MILESTONE_STATUSES = ['pending', 'in_progress', 'done', 'delayed', 'skipped'] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const TASK_STATUSES = ['assigned', 'acknowledged', 'in_progress', 'completed', 'blocked', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const OPEN_TASK_STATUSES: TaskStatus[] = ['assigned', 'acknowledged', 'in_progress', 'blocked'];

export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const REQUEST_STATUSES = ['open', 'awarded', 'closed', 'cancelled'] as const;
export const QUOTE_STATUSES = ['submitted', 'accepted', 'rejected', 'withdrawn'] as const;

export const CERTIFICATIONS = ['AEO-T1', 'AEO-T2', 'AEO-LO', 'ISO 9001', 'IATA', 'FIATA', 'MTO License', 'CHA License', 'WDRA', 'GDP (Pharma)', 'DG Certified', 'C-TPAT'] as const;

/** Event names emitted on the domain event bus and delivered to webhooks. */
export const WEBHOOK_EVENTS = [
  'shipment.created',
  'shipment.updated',
  'shipment.party_added',
  'milestone.updated',
  'task.assigned',
  'task.updated',
  'document.shared',
  'document.reviewed',
  'request.created',
  'request.invited',
  'quote.submitted',
  'quote.accepted',
  'quote.rejected',
  'message.query',
  'exception.raised',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const API_SCOPES = ['shipments:read', 'shipments:write', 'documents:read', 'documents:write', 'tasks:write', 'requests:read', 'quotes:write'] as const;
