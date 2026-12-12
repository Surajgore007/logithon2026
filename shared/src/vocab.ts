/**
 * Domain vocabulary shared by server and web. Dependency-free.
 */

export const SERVICE_CATEGORIES = [
  { id: 'freight_forwarder', label: 'Freight forwarder', short: 'Forwarder' },
  { id: 'customs_broker', label: 'Customs broker (CHA)', short: 'Customs broker' },
  { id: 'transporter', label: 'Transporter', short: 'Transporter' },
  { id: 'shipping_line', label: 'Shipping line / airline', short: 'Carrier' },
  { id: 'warehouse', label: 'Warehouse / CFS', short: 'Warehouse' },
  { id: 'insurance', label: 'Cargo insurance', short: 'Insurance' },
  { id: 'inspection', label: 'Inspection & certification', short: 'Inspection' },
  { id: 'packaging', label: 'Packaging & fumigation', short: 'Packaging' },
  { id: 'other', label: 'Other logistics service', short: 'Other' },
] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number]['id'];
export const CATEGORY_IDS = SERVICE_CATEGORIES.map((c) => c.id) as [ServiceCategory, ...ServiceCategory[]];
export const categoryLabel = (id: string) => SERVICE_CATEGORIES.find((c) => c.id === id)?.label ?? id;

/** A party role on a shipment: the exporter, a service category, or the overseas buyer (read-only). */
export type PartyRole = ServiceCategory | 'exporter';
export const roleLabel = (id: string) => (id === 'exporter' ? 'Exporter' : id === 'buyer' ? 'Overseas buyer' : categoryLabel(id));

export const MODES = [
  { id: 'sea_fcl', label: 'Sea – full container (FCL)', short: 'Sea FCL', family: 'sea' },
  { id: 'sea_lcl', label: 'Sea – shared container (LCL)', short: 'Sea LCL', family: 'sea' },
  { id: 'air', label: 'Air freight', short: 'Air', family: 'air' },
  { id: 'road', label: 'Road – cross-border', short: 'Road', family: 'road' },
] as const;
export type Mode = (typeof MODES)[number]['id'];
export type ModeFamily = (typeof MODES)[number]['family'];
export const MODE_IDS = MODES.map((m) => m.id) as [Mode, ...Mode[]];
export const modeLabel = (id: string) => MODES.find((m) => m.id === id)?.label ?? id;
export const modeFamily = (id: Mode): ModeFamily => MODES.find((m) => m.id === id)!.family;

export const CARGO_TYPES = [
  { id: 'general', label: 'General cargo' },
  { id: 'hazardous', label: 'Hazardous (DG)' },
  { id: 'reefer', label: 'Temperature controlled' },
  { id: 'perishable', label: 'Perishables' },
  { id: 'pharma', label: 'Pharmaceuticals' },
  { id: 'oversized', label: 'Oversized (ODC)' },
  { id: 'high_value', label: 'High value' },
  { id: 'textiles', label: 'Textiles & garments' },
  { id: 'engineering', label: 'Engineering goods' },
  { id: 'agri', label: 'Agri, spices & food' },
] as const;
export type CargoType = (typeof CARGO_TYPES)[number]['id'];
export const CARGO_IDS = CARGO_TYPES.map((c) => c.id) as [CargoType, ...CargoType[]];
export const cargoLabel = (id: string) => CARGO_TYPES.find((c) => c.id === id)?.label ?? id;

export const INCOTERMS = [
  { id: 'EXW', label: 'EXW – Ex Works' },
  { id: 'FCA', label: 'FCA – Free Carrier' },
  { id: 'FOB', label: 'FOB – Free On Board' },
  { id: 'CFR', label: 'CFR – Cost and Freight' },
  { id: 'CIF', label: 'CIF – Cost, Insurance and Freight' },
  { id: 'CPT', label: 'CPT – Carriage Paid To' },
  { id: 'CIP', label: 'CIP – Carriage and Insurance Paid To' },
  { id: 'DAP', label: 'DAP – Delivered at Place' },
  { id: 'DPU', label: 'DPU – Delivered at Place Unloaded' },
  { id: 'DDP', label: 'DDP – Delivered Duty Paid' },
] as const;
export type Incoterm = (typeof INCOTERMS)[number]['id'];
export const INCOTERM_IDS = INCOTERMS.map((i) => i.id) as [Incoterm, ...Incoterm[]];

export const CONTAINER_TYPES = ['20GP', '40GP', '40HC', '20RF', '40RF', '20OT', '40FR'] as const;
export const PACKAGE_TYPES = ['cartons', 'bales', 'pallets', 'bags', 'drums', 'crates', 'rolls', 'pieces'] as const;
export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'JPY', 'SGD'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const TRADE_LANES = [
  { id: 'europe', label: 'Europe' },
  { id: 'north_america', label: 'North America' },
  { id: 'middle_east', label: 'Middle East' },
  { id: 'south_east_asia', label: 'South-East Asia' },
  { id: 'far_east', label: 'Far East' },
  { id: 'africa', label: 'Africa' },
  { id: 'south_america', label: 'South America' },
  { id: 'oceania', label: 'Oceania' },
  { id: 'saarc', label: 'SAARC neighbours' },
  { id: 'cis', label: 'CIS / Central Asia' },
] as const;
export type TradeLane = (typeof TRADE_LANES)[number]['id'];
export const LANE_IDS = TRADE_LANES.map((l) => l.id) as [TradeLane, ...TradeLane[]];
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
  Mauritius: 'africa',
  Brazil: 'south_america', Chile: 'south_america', Argentina: 'south_america', Colombia: 'south_america', Peru: 'south_america',
  Australia: 'oceania', 'New Zealand': 'oceania',
  Nepal: 'saarc', Bangladesh: 'saarc', Bhutan: 'saarc', 'Sri Lanka': 'saarc', Maldives: 'saarc',
  Russia: 'cis', Kazakhstan: 'cis', Uzbekistan: 'cis',
};
export const COUNTRIES = Object.keys(COUNTRY_LANE).sort();
export const laneForCountry = (country?: string | null): TradeLane | null => (country && COUNTRY_LANE[country]) || null;

/** Countries reachable by road from India through a Land Customs Station / ICP. */
export const ROAD_COUNTRIES = ['Nepal', 'Bangladesh', 'Bhutan'];

/**
 * Destinations with an Indian trade agreement in force, where a preferential certificate of origin
 * usually lowers the buyer's import duty. Indicative list – see DECISIONS.md (D-12).
 */
export const FTA_COUNTRIES = [
  'United Arab Emirates', 'Australia', 'Japan', 'South Korea', 'Singapore', 'Malaysia', 'Thailand', 'Vietnam',
  'Indonesia', 'Philippines', 'Mauritius', 'Sri Lanka', 'Nepal', 'Bhutan', 'Bangladesh', 'Maldives',
];

export const INDIAN_PORTS = [
  { code: 'INNSA', name: 'Nhava Sheva (JNPT)', city: 'Navi Mumbai', state: 'Maharashtra', kind: 'sea' },
  { code: 'INMUN', name: 'Mundra', city: 'Mundra', state: 'Gujarat', kind: 'sea' },
  { code: 'INMAA', name: 'Chennai', city: 'Chennai', state: 'Tamil Nadu', kind: 'sea' },
  { code: 'INCCU', name: 'Kolkata', city: 'Kolkata', state: 'West Bengal', kind: 'sea' },
  { code: 'INCOK', name: 'Kochi', city: 'Kochi', state: 'Kerala', kind: 'sea' },
  { code: 'INTUT', name: 'Tuticorin', city: 'Tuticorin', state: 'Tamil Nadu', kind: 'sea' },
  { code: 'INVTZ', name: 'Visakhapatnam', city: 'Visakhapatnam', state: 'Andhra Pradesh', kind: 'sea' },
  { code: 'INPAV', name: 'Pipavav', city: 'Pipavav', state: 'Gujarat', kind: 'sea' },
  { code: 'INDEL4', name: 'Delhi Air Cargo', city: 'Delhi', state: 'Delhi', kind: 'air' },
  { code: 'INBOM4', name: 'Mumbai Air Cargo', city: 'Mumbai', state: 'Maharashtra', kind: 'air' },
  { code: 'INBLR4', name: 'Bengaluru Air Cargo', city: 'Bengaluru', state: 'Karnataka', kind: 'air' },
  { code: 'INMAA4', name: 'Chennai Air Cargo', city: 'Chennai', state: 'Tamil Nadu', kind: 'air' },
  { code: 'INTKD6', name: 'ICD Tughlakabad', city: 'Delhi', state: 'Delhi', kind: 'icd' },
  { code: 'INLDH6', name: 'ICD Ludhiana', city: 'Ludhiana', state: 'Punjab', kind: 'icd' },
  { code: 'INRXL6', name: 'Raxaul LCS (Nepal border)', city: 'Raxaul', state: 'Bihar', kind: 'land' },
  { code: 'INPTD6', name: 'Petrapole ICP (Bangladesh border)', city: 'Petrapole', state: 'West Bengal', kind: 'land' },
] as const;
export type PortCode = (typeof INDIAN_PORTS)[number]['code'];
export const portName = (code?: string | null) => INDIAN_PORTS.find((p) => p.code === code)?.name ?? code ?? '';

/** Approximate coordinates of Indian logistics hubs – used for proximity scoring. */
export const CITY_COORDS: Record<string, [number, number]> = {
  Mumbai: [19.076, 72.8777], 'Navi Mumbai': [19.033, 73.0297], Panvel: [18.9894, 73.1175], Bhiwandi: [19.2813, 73.0483],
  Pune: [18.5204, 73.8567], Nashik: [19.9975, 73.7898], Nagpur: [21.1458, 79.0882], Kolhapur: [16.705, 74.2433],
  Delhi: [28.7041, 77.1025], Gurugram: [28.4595, 77.0266], Noida: [28.5355, 77.391], Ludhiana: [30.901, 75.8573],
  Panipat: [29.3909, 76.9635], Jaipur: [26.9124, 75.7873], Jodhpur: [26.2389, 73.0243], Kanpur: [26.4499, 80.3319],
  Moradabad: [28.8386, 78.7733], Agra: [27.1767, 78.0081], Ahmedabad: [23.0225, 72.5714], Surat: [21.1702, 72.8311],
  Vadodara: [22.3072, 73.1812], Rajkot: [22.3039, 70.8022], Unjha: [23.8, 72.39], Mundra: [22.8394, 69.7219],
  Pipavav: [20.9, 71.5], Kandla: [23.0333, 70.2167], Chennai: [13.0827, 80.2707], Coimbatore: [11.0168, 76.9558],
  Tiruppur: [11.1085, 77.3411], Tuticorin: [8.7642, 78.1348], Bengaluru: [12.9716, 77.5946], Hyderabad: [17.385, 78.4867],
  Kochi: [9.9312, 76.2673], Visakhapatnam: [17.6868, 83.2185], Kolkata: [22.5726, 88.3639], Raxaul: [26.9833, 84.85],
  Petrapole: [23.0333, 88.8833], Indore: [22.7196, 75.8577], Guntur: [16.3067, 80.4365],
};
export const CITIES = Object.keys(CITY_COORDS).sort();

export const INDIAN_STATES = [
  'Maharashtra', 'Gujarat', 'Delhi', 'Haryana', 'Punjab', 'Rajasthan', 'Uttar Pradesh', 'Tamil Nadu', 'Karnataka',
  'Telangana', 'Kerala', 'Andhra Pradesh', 'West Bengal', 'Bihar', 'Madhya Pradesh',
] as const;

/** Foreign cities → country + main gateway, used by intent search. */
export const FOREIGN_PLACES: Record<string, { country: string; port?: string }> = {
  dubai: { country: 'United Arab Emirates', port: 'AEJEA Jebel Ali' },
  'jebel ali': { country: 'United Arab Emirates', port: 'AEJEA Jebel Ali' },
  'abu dhabi': { country: 'United Arab Emirates', port: 'AEKHL Khalifa' },
  sharjah: { country: 'United Arab Emirates', port: 'AEJEA Jebel Ali' },
  riyadh: { country: 'Saudi Arabia', port: 'SADMM Dammam' },
  jeddah: { country: 'Saudi Arabia', port: 'SAJED Jeddah' },
  doha: { country: 'Qatar', port: 'QAHMD Hamad' },
  hamburg: { country: 'Germany', port: 'DEHAM Hamburg' },
  frankfurt: { country: 'Germany', port: 'DEHAM Hamburg' },
  rotterdam: { country: 'Netherlands', port: 'NLRTM Rotterdam' },
  antwerp: { country: 'Belgium', port: 'BEANR Antwerp' },
  london: { country: 'United Kingdom', port: 'GBFXT Felixstowe' },
  felixstowe: { country: 'United Kingdom', port: 'GBFXT Felixstowe' },
  'new york': { country: 'United States', port: 'USNYC New York' },
  'los angeles': { country: 'United States', port: 'USLAX Los Angeles' },
  houston: { country: 'United States', port: 'USHOU Houston' },
  toronto: { country: 'Canada', port: 'CAMTR Montreal' },
  singapore: { country: 'Singapore', port: 'SGSIN Singapore' },
  'kuala lumpur': { country: 'Malaysia', port: 'MYPKG Port Klang' },
  bangkok: { country: 'Thailand', port: 'THLCH Laem Chabang' },
  'ho chi minh': { country: 'Vietnam', port: 'VNSGN Ho Chi Minh' },
  jakarta: { country: 'Indonesia', port: 'IDJKT Jakarta' },
  shanghai: { country: 'China', port: 'CNSHA Shanghai' },
  tokyo: { country: 'Japan', port: 'JPTYO Tokyo' },
  busan: { country: 'South Korea', port: 'KRPUS Busan' },
  sydney: { country: 'Australia', port: 'AUSYD Sydney' },
  melbourne: { country: 'Australia', port: 'AUMEL Melbourne' },
  durban: { country: 'South Africa', port: 'ZADUR Durban' },
  mombasa: { country: 'Kenya', port: 'KEMBA Mombasa' },
  lagos: { country: 'Nigeria', port: 'NGAPP Apapa' },
  kathmandu: { country: 'Nepal' },
  birgunj: { country: 'Nepal' },
  dhaka: { country: 'Bangladesh' },
  benapole: { country: 'Bangladesh' },
  colombo: { country: 'Sri Lanka', port: 'LKCMB Colombo' },
};

export const CERTIFICATIONS = [
  'AEO-T1', 'AEO-T2', 'AEO-T3', 'AEO-LO', 'ISO 9001', 'IATA', 'FIATA', 'MTO licence', 'WDRA', 'GDP (pharma)',
  'DG certified', 'C-TPAT',
] as const;

export const DOCUMENT_TYPES = [
  { id: 'commercial_invoice', label: 'Commercial invoice', commercial: true },
  { id: 'packing_list', label: 'Packing list', commercial: false },
  { id: 'purchase_order', label: 'Purchase order', commercial: true },
  { id: 'shipping_instructions', label: 'Shipping instructions / SLI', commercial: false },
  { id: 'booking_confirmation', label: 'Booking confirmation', commercial: false },
  { id: 'shipping_bill', label: 'Shipping bill', commercial: true },
  { id: 'vgm_declaration', label: 'VGM declaration', commercial: false },
  { id: 'bill_of_lading', label: 'Bill of lading', commercial: false },
  { id: 'airway_bill', label: 'Air waybill', commercial: false },
  { id: 'lorry_receipt', label: 'Lorry receipt / CMR', commercial: false },
  { id: 'eway_bill', label: 'E-way bill', commercial: true },
  { id: 'certificate_of_origin', label: 'Certificate of origin', commercial: false },
  { id: 'insurance_certificate', label: 'Insurance certificate', commercial: true },
  { id: 'phytosanitary', label: 'Phytosanitary certificate', commercial: false },
  { id: 'fumigation_certificate', label: 'Fumigation certificate', commercial: false },
  { id: 'msds', label: 'MSDS', commercial: false },
  { id: 'dg_declaration', label: 'Dangerous goods declaration', commercial: false },
  { id: 'inspection_certificate', label: 'Inspection certificate', commercial: false },
  { id: 'letter_of_credit', label: 'Letter of credit', commercial: true },
  { id: 'handover_photo', label: 'Handover photo', commercial: false },
  { id: 'other', label: 'Other', commercial: false },
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number]['id'];
export const DOC_TYPE_IDS = DOCUMENT_TYPES.map((d) => d.id) as [DocumentType, ...DocumentType[]];
export const docTypeLabel = (id: string) => DOCUMENT_TYPES.find((d) => d.id === id)?.label ?? id;
/** Documents that reveal prices. Parties without `viewCommercials` cannot see them, whoever shares them. */
export const isCommercialDoc = (id: string) => DOCUMENT_TYPES.find((d) => d.id === id)?.commercial ?? false;

export const EXCEPTION_TYPES = [
  { id: 'delay', label: 'Delay' },
  { id: 'customs_query', label: 'Customs query' },
  { id: 'rollover', label: 'Rollover (cargo not loaded)' },
  { id: 'damage', label: 'Damage / shortage' },
  { id: 'missing_document', label: 'Missing document' },
  { id: 'cutoff_risk', label: 'Cutoff at risk' },
  { id: 'mismatch', label: 'Document mismatch' },
  { id: 'deadlock', label: 'Stalled / deadlocked work' },
  { id: 'promise_missed', label: 'Missed commitment' },
  { id: 'other', label: 'Other' },
] as const;
export type ExceptionType = (typeof EXCEPTION_TYPES)[number]['id'];
export const EXCEPTION_TYPE_IDS = EXCEPTION_TYPES.map((e) => e.id) as [ExceptionType, ...ExceptionType[]];
export const exceptionTypeLabel = (id: string) => EXCEPTION_TYPES.find((e) => e.id === id)?.label ?? id;
export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const WEBHOOK_EVENTS = [
  'shipment.created', 'shipment.updated', 'shipment.status_changed', 'party.invited', 'party.joined', 'party.removed',
  'milestone.updated', 'task.assigned', 'task.updated', 'document.shared', 'document.reviewed', 'request.created',
  'request.invited', 'quote.submitted', 'quote.accepted', 'quote.rejected', 'query.raised', 'exception.raised',
  'exception.resolved', 'handover.confirmed',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const API_SCOPES = [
  'shipments:read', 'shipments:write', 'milestones:write', 'documents:read', 'documents:write', 'tasks:write',
  'requests:read', 'quotes:write',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const ORG_KINDS = ['exporter', 'provider', 'platform'] as const;
export type OrgKind = (typeof ORG_KINDS)[number];
export const ORG_ROLES = ['owner', 'admin', 'staff', 'viewer'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export const CAPACITY = ['available', 'limited', 'full'] as const;
