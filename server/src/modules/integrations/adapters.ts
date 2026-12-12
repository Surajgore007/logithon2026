import { sha256 } from '../../lib/crypto';
import type { Actor } from '../../lib/actor';
import { badRequest } from '../../lib/errors';
import { getAccess, requireActive } from '../shipments/access';

/**
 * Government and carrier connectors are interfaces with clearly labelled MOCK implementations.
 * Softlink is not connected to ICEGATE, ULIP or any carrier. A real adapter needs the
 * organisation's own credentials/registration (ICEGATE partner onboarding, ULIP API access via
 * NLDSL, carrier API contracts) – see DECISIONS.md (D-16). Mock results are deterministic per input
 * so demos are repeatable, never update a shipment by themselves, and always carry `mock: true`.
 */
export interface AdapterResult<T> {
  adapter: string;
  mock: boolean;
  notice: string;
  checkedAt: string;
  data: T;
}

export interface CustomsAdapter {
  name: string;
  shippingBillStatus(input: { sbNo: string; sbDate?: string | null; portCode: string }): Promise<AdapterResult<{ sbNo: string; status: string; leoDate: string | null; remarks: string }>>;
}
export interface TrackingAdapter {
  name: string;
  track(input: { containerNo?: string | null; vehicleNo?: string | null; blNo?: string | null }): Promise<AdapterResult<{ events: { at: string; event: string; location: string }[] }>>;
}

const MOCK_NOTICE = 'MOCK DATA – not connected to the real system. Do not use for decisions.';
const seed = (s: string) => parseInt(sha256(s).slice(0, 8), 16);

export const mockIcegate: CustomsAdapter = {
  name: 'ICEGATE (mock)',
  async shippingBillStatus({ sbNo, sbDate, portCode }) {
    const n = seed(`${sbNo}${portCode}`) % 4;
    const statuses = ['Filed – awaiting assessment', 'Assessed – goods to be examined', 'Let Export Order granted', 'Query raised by Customs'];
    const base = sbDate ? new Date(sbDate) : new Date();
    return {
      adapter: 'icegate',
      mock: true,
      notice: MOCK_NOTICE,
      checkedAt: new Date().toISOString(),
      data: { sbNo, status: statuses[n]!, leoDate: n === 2 ? new Date(base.getTime() + 36 * 3600_000).toISOString() : null, remarks: n === 3 ? 'Mock: clarify HS classification' : 'Mock response' },
    };
  },
};

function mockEvents(key: string, kind: 'vehicle' | 'container') {
  const n = (seed(key) % 3) + 2;
  const now = Date.now();
  const places = kind === 'vehicle' ? ['Factory gate', 'Toll plaza NH48', 'Bhiwandi bypass', 'CFS gate'] : ['Empty depot', 'Factory (stuffing)', 'Terminal gate-in', 'Loaded on vessel'];
  return Array.from({ length: n }, (_, i) => ({ at: new Date(now - (n - i) * 5 * 3600_000).toISOString(), event: kind === 'vehicle' ? 'GPS ping' : places[i]!, location: places[i % places.length]! }));
}

export const mockUlip: TrackingAdapter = {
  name: 'ULIP (mock)',
  async track({ vehicleNo, containerNo }) {
    if (!vehicleNo && !containerNo) throw badRequest('Add a vehicle or container number first');
    return { adapter: 'ulip', mock: true, notice: MOCK_NOTICE, checkedAt: new Date().toISOString(), data: { events: mockEvents(vehicleNo ?? containerNo!, vehicleNo ? 'vehicle' : 'container') } };
  },
};

export const mockCarrier: TrackingAdapter = {
  name: 'Carrier tracking (mock)',
  async track({ containerNo, blNo }) {
    if (!containerNo && !blNo) throw badRequest('Add a container or B/L number first');
    return { adapter: 'carrier', mock: true, notice: MOCK_NOTICE, checkedAt: new Date().toISOString(), data: { events: mockEvents(containerNo ?? blNo!, 'container') } };
  },
};

export const ADAPTERS = [
  { id: 'icegate', name: 'ICEGATE – shipping bill status', mode: 'mock', needs: 'ICEGATE registration and partner API access (via your customs broker)' },
  { id: 'ulip', name: 'ULIP – vehicle / container tracking', mode: 'mock', needs: 'ULIP API credentials (Ministry of Commerce, NLDSL)' },
  { id: 'carrier', name: 'Carrier tracking (shipping line / airline)', mode: 'mock', needs: 'Carrier API contract (e.g. DCSA Track & Trace) or a visibility provider' },
  { id: 'inbound', name: 'Inbound tracking events (POST /api/v1/tracking-events)', mode: 'live', needs: 'An API key with milestones:write' },
] as const;

export async function runAdapter(actor: Actor, shipmentId: string, adapter: 'icegate' | 'ulip' | 'carrier') {
  const a = await getAccess(actor, shipmentId);
  requireActive(a);
  const s = a.shipment;
  if (adapter === 'icegate') {
    if (!s.sbNo) throw badRequest('The shipping bill number is not on the shipment yet');
    return mockIcegate.shippingBillStatus({ sbNo: s.sbNo, sbDate: s.sbDate?.toISOString(), portCode: s.originPort });
  }
  if (adapter === 'ulip') return mockUlip.track({ vehicleNo: s.vehicleNo, containerNo: s.containerNos[0] });
  return mockCarrier.track({ containerNo: s.containerNos[0], blNo: s.blNo });
}
