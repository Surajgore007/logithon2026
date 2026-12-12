import {
  CARGO_TYPES,
  CITIES,
  COUNTRIES,
  DOCUMENT_TYPES,
  INDIAN_PORTS,
  INDIAN_STATES,
  MODES,
  SERVICE_CATEGORIES,
  TRADE_LANES,
} from '@shared/constants';

export * from '@shared/constants';

/** Ready-made <Select> option lists. */
export const opt = {
  categories: SERVICE_CATEGORIES.map((c) => ({ value: c.id, label: c.label })),
  modes: MODES.map((m) => ({ value: m.id, label: m.label })),
  cargo: CARGO_TYPES.map((c) => ({ value: c.id, label: c.label })),
  lanes: TRADE_LANES.map((l) => ({ value: l.id, label: l.label })),
  countries: COUNTRIES.map((c) => ({ value: c, label: c })),
  cities: CITIES.map((c) => ({ value: c, label: c })),
  states: INDIAN_STATES.map((s) => ({ value: s, label: s })),
  ports: INDIAN_PORTS.map((p) => ({ value: p.code, label: `${p.name} (${p.code})` })),
  docTypes: DOCUMENT_TYPES.map((d) => ({ value: d.id, label: d.label })),
};

export const portLabel = (code?: string | null) => (code ? (INDIAN_PORTS.find((p) => p.code === code)?.name ?? code) : '—');
export const roleLabel = (role: string) => (role === 'exporter' ? 'Exporter' : (SERVICE_CATEGORIES.find((c) => c.id === role)?.label ?? role));
