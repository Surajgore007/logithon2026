import { describe, expect, it } from 'vitest';
import {
  InvalidTransitionError,
  MilestoneStatus,
  QuoteStatus,
  ShipmentStatus,
  TaskStatus,
  checkGstin,
  checkIec,
  checkPan,
  defaultPartyPermissions,
  demoGstin,
  documentRequirements,
  buildPlan,
  requiredRoles,
} from './index';

describe('state machines', () => {
  it('rejects delivered before departure', () => {
    expect(ShipmentStatus.can('planning', 'delivered')).toBe(false);
    expect(ShipmentStatus.can('booked', 'delivered')).toBe(false);
    expect(() => ShipmentStatus.assert('booked', 'delivered')).toThrow(InvalidTransitionError);
    expect(ShipmentStatus.can('in_transit', 'delivered')).toBe(true);
  });
  it('closed and cancelled are terminal', () => {
    expect(ShipmentStatus.terminal).toEqual(expect.arrayContaining(['closed', 'cancelled']));
    expect(ShipmentStatus.next('closed')).toEqual([]);
  });
  it('cannot un-cancel or re-open a delivered shipment to planning', () => {
    expect(ShipmentStatus.can('cancelled', 'planning')).toBe(false);
    expect(ShipmentStatus.can('delivered', 'planning')).toBe(false);
  });
  it('task must be accepted before it can be worked on', () => {
    expect(TaskStatus.can('assigned', 'accepted')).toBe(true);
    expect(TaskStatus.can('assigned', 'done')).toBe(false);
  });
  it('milestone done can only reopen to in_progress', () => {
    expect(MilestoneStatus.next('done')).toEqual(['in_progress']);
  });
  it('an accepted quote cannot be withdrawn', () => {
    expect(QuoteStatus.can('accepted', 'withdrawn')).toBe(false);
  });
  it('error message is plain language', () => {
    try {
      ShipmentStatus.assert('planning', 'in_transit');
    } catch (e) {
      expect((e as Error).message).toBe('Cannot change shipment from "planning" to "in transit"');
    }
  });
});

describe('KYC format checks', () => {
  const pan = 'AAACK1234F';
  it('accepts a well-formed PAN and names the holder type', () => {
    const r = checkPan(pan);
    expect(r.ok).toBe(true);
    expect(r.message).toContain('company');
  });
  it('rejects a PAN with an invalid holder type', () => {
    expect(checkPan('AAAXK1234F').ok).toBe(false);
  });
  it('GSTIN check digit is validated', () => {
    const g = demoGstin('27', pan);
    expect(checkGstin(g, pan).ok).toBe(true);
    const typo = g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A');
    expect(checkGstin(typo).ok).toBe(false);
  });
  it('GSTIN must embed the PAN', () => {
    expect(checkGstin(demoGstin('27', pan), 'AAACZ9999Z').ok).toBe(false);
  });
  it('invalid state code is rejected', () => {
    expect(checkGstin(demoGstin('45', pan)).ok).toBe(false);
  });
  it('never claims verification', () => {
    for (const r of [checkPan(pan), checkGstin(demoGstin('27', pan)), checkIec(pan)]) expect(r.message.toLowerCase()).not.toContain('verified');
  });
});

describe('permissions', () => {
  it('transporter does not see commercial values by default', () => {
    expect(defaultPartyPermissions('transporter').viewCommercials).toBe(false);
    expect(defaultPartyPermissions('warehouse').viewCommercials).toBe(false);
  });
  it('customs broker sees them (it files the shipping bill from the invoice)', () => {
    expect(defaultPartyPermissions('customs_broker').viewCommercials).toBe(true);
  });
});

describe('plans follow export order', () => {
  for (const mode of ['sea_fcl', 'sea_lcl', 'air', 'road'] as const) {
    it(`${mode}: shipping bill before LEO before departure`, () => {
      const codes = buildPlan(mode, 'FOB', {}).map((m) => m.code);
      const sb = codes.indexOf('SB_FILED');
      const leo = codes.indexOf('LEO_GRANTED');
      expect(sb).toBeGreaterThanOrEqual(0);
      expect(leo).toBeGreaterThan(sb);
      // departure from India: vessel loaded / flight departed / border crossed (road trucks load at the factory before the SB is filed at the land customs station)
      const dep = codes.findIndex((c) => /^(LOADED|DEPARTED|SAILED|BORDER_CROSSED)$/.test(c));
      if (dep >= 0) expect(dep).toBeGreaterThan(leo);
      const del = codes.findIndex((c) => /DELIVER/.test(c));
      if (del >= 0 && dep >= 0) expect(del).toBeGreaterThan(dep);
    });
  }
  it('sea: VGM before loading', () => {
    const codes = buildPlan('sea_fcl', 'FOB', {}).map((m) => m.code);
    const vgm = codes.findIndex((c) => c.includes('VGM'));
    expect(vgm).toBeGreaterThanOrEqual(0);
    expect(vgm).toBeLessThan(codes.indexOf('LOADED'));
  });
  it('CIF adds insurance; agri adds inspection', () => {
    const roles = requiredRoles({ mode: 'sea_fcl', incoterm: 'CIF', cargoType: 'agri' }).map((r) => r.role);
    expect(roles).toEqual(expect.arrayContaining(['insurance', 'inspection', 'customs_broker']));
  });
  it('EXW leaves main carriage to the buyer', () => {
    const fwd = requiredRoles({ mode: 'sea_fcl', incoterm: 'EXW' }).find((r) => r.role === 'freight_forwarder');
    expect(fwd?.buyerNominated ?? true).toBe(true);
  });
});

describe('document requirements', () => {
  it('sea shipments need VGM and B/L; road does not need a B/L', () => {
    const sea = documentRequirements({ mode: 'sea_fcl', incoterm: 'FOB' }).map((d) => d.type);
    expect(sea).toEqual(expect.arrayContaining(['commercial_invoice', 'packing_list', 'shipping_bill', 'vgm_declaration', 'bill_of_lading']));
    const road = documentRequirements({ mode: 'road', incoterm: 'DAP', invoiceValueInrMinor: 10_000_000 }).map((d) => d.type);
    expect(road).not.toContain('bill_of_lading');
    expect(road).toContain('eway_bill');
  });
  it('spices need a phytosanitary certificate', () => {
    const t = documentRequirements({ mode: 'sea_lcl', incoterm: 'FOB', commodity: 'Turmeric fingers', cargoType: 'agri' }).map((d) => d.type);
    expect(t).toContain('phytosanitary');
  });
});
