import {
  CITY_COORDS, COUNTRY_LANE, FOREIGN_PLACES, INDIAN_PORTS, INDIAN_STATES, ROAD_COUNTRIES, laneForCountry, requiredRoles,
  type CargoType, type Incoterm, type Mode, type RoleNeed,
} from '@softlink/shared';
import { aiMode, aiParseIntent } from '../../platform/ai';
import { haversineKm } from '../matching/engine';

/**
 * Intent search: "send 2 tonnes of spices from Panvel to Dubai" → structured shipment fields and
 * the services needed. Rules run first and always; with an AI key, Claude's reading fills gaps
 * the rules could not resolve. The result lists which engine produced it and what was assumed.
 */
export interface ParsedIntent {
  commodity: string | null;
  cargoType: CargoType;
  weightKg: number | null;
  originCity: string | null;
  originState: string | null;
  originPort: string | null;
  destCity: string | null;
  destCountry: string | null;
  destPort: string | null;
  tradeLane: string | null;
  mode: Mode;
  incoterm: Incoterm;
  urgent: boolean;
  services: RoleNeed[];
  assumptions: string[];
  engine: 'rules' | 'claude+rules';
}

const CARGO_WORDS: [RegExp, CargoType][] = [
  [/lithium|batter(y|ies)|chemical|paint|solvent|acid|flammable|hazardous|\bdg\b|aerosol|perfume/i, 'hazardous'],
  [/frozen|chilled|reefer|seafood|fish|shrimp|prawn|meat|dairy|ice cream/i, 'reefer'],
  [/fresh|mango|grape|banana|pomegranate|vegetable|onion|flower|fruit/i, 'perishable'],
  [/pharma|medicine|drug|vaccine|tablet|capsule|api\b/i, 'pharma'],
  [/spice|chilli|chili|turmeric|cumin|jeera|cardamom|pepper|rice|wheat|tea|coffee|pulse|seed|sesame|groundnut|cashew|jaggery/i, 'agri'],
  [/garment|apparel|textile|fabric|yarn|cotton|towel|saree|hosiery|knit/i, 'textiles'],
  [/machine|pump|valve|auto part|engine|bearing|casting|forging|tool|steel|motor/i, 'engineering'],
  [/jewel|gold|silver|diamond|gem/i, 'high_value'],
  [/turbine|transformer|odc|over.?dimension|heavy lift/i, 'oversized'],
];

const cityState = (city: string) => {
  const port = INDIAN_PORTS.find((p) => p.city.toLowerCase() === city.toLowerCase());
  if (port) return port.state;
  const known: Record<string, string> = {
    Mumbai: 'Maharashtra', 'Navi Mumbai': 'Maharashtra', Panvel: 'Maharashtra', Bhiwandi: 'Maharashtra', Pune: 'Maharashtra', Nashik: 'Maharashtra', Nagpur: 'Maharashtra', Kolhapur: 'Maharashtra',
    Delhi: 'Delhi', Gurugram: 'Haryana', Noida: 'Uttar Pradesh', Ludhiana: 'Punjab', Panipat: 'Haryana', Jaipur: 'Rajasthan', Jodhpur: 'Rajasthan', Kanpur: 'Uttar Pradesh', Moradabad: 'Uttar Pradesh', Agra: 'Uttar Pradesh',
    Ahmedabad: 'Gujarat', Surat: 'Gujarat', Vadodara: 'Gujarat', Rajkot: 'Gujarat', Unjha: 'Gujarat', Kandla: 'Gujarat', Chennai: 'Tamil Nadu', Coimbatore: 'Tamil Nadu', Tiruppur: 'Tamil Nadu',
    Bengaluru: 'Karnataka', Hyderabad: 'Telangana', Kochi: 'Kerala', Visakhapatnam: 'Andhra Pradesh', Kolkata: 'West Bengal', Indore: 'Madhya Pradesh', Guntur: 'Andhra Pradesh', Raxaul: 'Bihar', Petrapole: 'West Bengal',
  };
  return known[city] ?? null;
};

/** Nearest gateway of the right kind (sea port, air cargo terminal, land border). */
export function nearestGateway(city: string | null, mode: Mode, destCountry: string | null): string | null {
  if (mode === 'road') {
    if (destCountry === 'Nepal') return 'INRXL6';
    if (destCountry === 'Bangladesh') return 'INPTD6';
    return null;
  }
  const kind = mode === 'air' ? 'air' : 'sea';
  const from = city ? CITY_COORDS[city] : null;
  const candidates = INDIAN_PORTS.filter((p) => p.kind === kind);
  if (!from) return candidates[0]?.code ?? null;
  let best: { code: string; d: number } | null = null;
  for (const p of candidates) {
    const at = CITY_COORDS[p.city];
    if (!at) continue;
    const d = haversineKm(from, at);
    if (!best || d < best.d) best = { code: p.code, d };
  }
  return best?.code ?? null;
}

function findIndianCity(text: string): string | null {
  const lower = text.toLowerCase();
  const names = Object.keys(CITY_COORDS).sort((a, b) => b.length - a.length);
  const from = lower.match(/\bfrom\s+([a-z .]+?)(?:\s+(?:to|by|via|in|on|for)\b|[,.]|$)/);
  if (from) {
    const hit = names.find((n) => from[1]!.trim().startsWith(n.toLowerCase()));
    if (hit) return hit;
  }
  return names.find((n) => new RegExp(`\\b${n.toLowerCase()}\\b`).test(lower)) ?? null;
}

function findDestination(text: string): { city: string | null; country: string | null; port: string | null } {
  const lower = text.toLowerCase();
  const to = lower.match(/\bto\s+([a-z .]+?)(?:\s+(?:by|via|from|in|on|before|within)\b|[,.]|$)/);
  const scope = to ? to[1]!.trim() : lower;
  const places = Object.keys(FOREIGN_PLACES).sort((a, b) => b.length - a.length);
  const place = places.find((p) => new RegExp(`\\b${p}\\b`).test(scope)) ?? places.find((p) => new RegExp(`\\b${p}\\b`).test(lower));
  if (place) {
    const v = FOREIGN_PLACES[place]!;
    return { city: place.replace(/\b\w/g, (c) => c.toUpperCase()), country: v.country, port: v.port ?? null };
  }
  const countries = Object.keys(COUNTRY_LANE).sort((a, b) => b.length - a.length);
  const aliases: Record<string, string> = { uae: 'United Arab Emirates', usa: 'United States', us: 'United States', america: 'United States', uk: 'United Kingdom', britain: 'United Kingdom', korea: 'South Korea', ksa: 'Saudi Arabia' };
  for (const [alias, country] of Object.entries(aliases)) if (new RegExp(`\\b${alias}\\b`).test(scope)) return { city: null, country, port: null };
  const c = countries.find((n) => new RegExp(`\\b${n.toLowerCase()}\\b`).test(scope)) ?? countries.find((n) => new RegExp(`\\b${n.toLowerCase()}\\b`).test(lower));
  return { city: null, country: c ?? null, port: null };
}

export function parseIntentRules(text: string) {
  const t = text.trim();
  const assumptions: string[] = [];
  const w = t.match(/(\d+(?:[.,]\d+)?)\s*(metric tonnes?|tonnes?|tons?|mt|t|kgs?|kilograms?|quintals?)\b/i);
  let weightKg: number | null = null;
  if (w) {
    const n = Number(w[1]!.replace(',', '.'));
    const unit = w[2]!.toLowerCase();
    weightKg = unit.startsWith('k') ? n : unit.startsWith('q') ? n * 100 : n * 1000;
  }
  const commodityMatch =
    t.match(/\b(?:of|with)\s+([a-z][a-z \-&]{2,40}?)\s+(?:from|to|by|via)\b/i) ??
    t.match(/\b(?:send|ship|export|move|dispatch)\s+(?:\d[\d.,]*\s*\w+\s+)?(?:of\s+)?([a-z][a-z \-&]{2,40}?)\s+(?:from|to|by)\b/i);
  const commodity = commodityMatch ? commodityMatch[1]!.trim() : null;
  const cargoType = (CARGO_WORDS.find(([re]) => re.test(t))?.[1] ?? 'general') as CargoType;
  const originCity = findIndianCity(t);
  const dest = findDestination(t);
  const urgent = /\b(urgent|asap|express|immediately|within \d+ days?|by air|air ?freight|courier)\b/i.test(t);
  const explicitIncoterm = t.match(/\b(EXW|FCA|FAS|FOB|CFR|CIF|CPT|CIP|DAP|DPU|DDP)\b/i)?.[1]?.toUpperCase() as Incoterm | undefined;
  let mode: Mode;
  if (/\b(by road|truck|lorry)\b/i.test(t) || (dest.country && ROAD_COUNTRIES.includes(dest.country))) mode = 'road';
  else if (/\b(by air|air ?freight|air cargo|flight|courier)\b/i.test(t)) mode = 'air';
  else if (/\b(fcl|full container|20 ?ft|40 ?ft|20gp|40gp|40hc|containers?)\b/i.test(t)) mode = 'sea_fcl';
  else if (/\b(lcl|part load|consol)/i.test(t)) mode = 'sea_lcl';
  else if (urgent && (weightKg ?? 0) <= 1000) {
    mode = 'air';
    assumptions.push('Air freight because the shipment is urgent and light');
  } else if (weightKg != null && weightKg < 10_000) {
    mode = 'sea_lcl';
    assumptions.push(`Sea LCL because ${Math.round(weightKg / 100) / 10} t is less than a container load`);
  } else {
    mode = 'sea_fcl';
    assumptions.push(weightKg ? 'Sea FCL for a container-sized load' : 'Sea FCL – weight not given');
  }
  const incoterm: Incoterm = explicitIncoterm ?? (mode === 'sea_fcl' || mode === 'sea_lcl' ? 'FOB' : mode === 'road' ? 'DAP' : 'FCA');
  if (!explicitIncoterm) assumptions.push(`Incoterm ${incoterm} assumed – change it if your contract says otherwise`);
  return { commodity, cargoType, weightKg, originCity, destCity: dest.city, destCountry: dest.country, destPort: dest.port, mode, incoterm, urgent, assumptions };
}

export async function parseIntent(text: string): Promise<ParsedIntent> {
  const r = parseIntentRules(text);
  let engine: ParsedIntent['engine'] = 'rules';
  if (aiMode() === 'claude' && (!r.originCity || !r.destCountry || !r.commodity)) {
    const ai = await aiParseIntent(text);
    if (ai) {
      engine = 'claude+rules';
      r.commodity ??= ai.commodity;
      if (!r.originCity && ai.originCity && CITY_COORDS[ai.originCity]) r.originCity = ai.originCity;
      if (!r.destCountry && ai.destCountry && COUNTRY_LANE[ai.destCountry]) r.destCountry = ai.destCountry;
      r.destCity ??= ai.destCity;
      r.weightKg ??= ai.weightKg;
      if (r.cargoType === 'general' && ai.cargoType) r.cargoType = ai.cargoType;
    }
  }
  const originState = r.originCity ? cityState(r.originCity) : null;
  if (!r.originCity) r.assumptions.push('Origin city not recognised – pick it on the next screen');
  if (!r.destCountry) r.assumptions.push('Destination not recognised – pick the country on the next screen');
  const originPort = nearestGateway(r.originCity, r.mode, r.destCountry);
  if (originPort) r.assumptions.push(`Nearest gateway: ${INDIAN_PORTS.find((p) => p.code === originPort)?.name}`);
  const services = requiredRoles({ mode: r.mode, incoterm: r.incoterm, cargoType: r.cargoType, hazardous: r.cargoType === 'hazardous' });
  return {
    ...r,
    originState: originState && (INDIAN_STATES as readonly string[]).includes(originState) ? originState : originState,
    originPort,
    tradeLane: laneForCountry(r.destCountry),
    services,
    engine,
  };
}
