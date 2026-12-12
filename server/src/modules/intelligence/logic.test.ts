import { describe, expect, it } from 'vitest';
import { detectDeadlocks, type WaitNode } from './deadlock';
import { parseIntentRules, nearestGateway } from './intent';
import { extractWithRules, findMismatches } from '../documents/extract';

const now = new Date('2026-12-12T10:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
const node = (id: string, owner: string, waitsOn: [string, 'hard' | 'soft'][] = [], ageH = 1, kind: WaitNode['kind'] = 'task', status = 'accepted'): WaitNode => ({
  id, kind, label: id, ownerOrgId: owner, status, lastActivityAt: hoursAgo(ageH), waitsOn,
});

describe('Deadlock Breaker', () => {
  it('finds a circular wait and names who must act', () => {
    const f = detectDeadlocks([node('sb', 'cha', [['inv', 'soft']]), node('inv', 'exp', [['sb', 'hard']])], now);
    const cycle = f.find((x) => x.kind === 'cycle');
    expect(cycle).toBeTruthy();
    expect(cycle!.nodeIds.sort()).toEqual(['inv', 'sb']);
    expect(['cha', 'exp']).toContain(cycle!.mustActOrgId);
    expect(cycle!.action.length).toBeGreaterThan(5);
  });

  it('traces a stall to the first item that is not itself waiting', () => {
    const f = detectDeadlocks([node('load', 'line', [['leo', 'hard']], 40), node('leo', 'cha', [['q1', 'soft']], 40), node('q1', 'exp', [], 30, 'query', 'open')], now);
    const stall = f.find((x) => x.kind === 'stall');
    expect(stall?.mustActOrgId).toBe('exp');
    expect(stall?.action).toContain('answer the query');
  });

  it('reports nothing for healthy, recent work', () => {
    expect(detectDeadlocks([node('a', 'x', [['b', 'hard']], 2), node('b', 'y', [], 2)], now)).toEqual([]);
  });

  it('reports each cycle once', () => {
    const f = detectDeadlocks([node('a', 'x', [['b', 'hard']]), node('b', 'y', [['c', 'hard']]), node('c', 'z', [['a', 'hard']])], now);
    expect(f.filter((x) => x.kind === 'cycle')).toHaveLength(1);
  });
});

describe('intent search (rule-based)', () => {
  it('turns a sentence into shipment requirements', () => {
    const r = parseIntentRules('send 2 tonnes of spices from Panvel to Dubai');
    expect(r.weightKg).toBe(2000);
    expect(r.originCity).toBe('Panvel');
    expect(r.destCountry).toBe('United Arab Emirates');
    expect(r.cargoType).toBe('agri');
    expect(r.mode).toBe('sea_lcl');
  });
  it('recognises urgency and air', () => {
    const r = parseIntentRules('urgent 300 kg machine parts by air from Pune to Frankfurt');
    expect(r.mode).toBe('air');
    expect(r.urgent).toBe(true);
  });
  it('picks the gateway port for the origin', () => {
    expect(nearestGateway('Panvel', 'sea_lcl', null)).toBe('INNSA');
  });
});

describe('document extraction and mismatch check', () => {
  it('extracts key fields from invoice text', () => {
    const f = extractWithRules('COMMERCIAL INVOICE\nInvoice No: KA/26/501\nTotal: USD 9,000.00\nGross Weight: 3,060 kg\nPackages: 120 bags\nHS Code: 0904 22 11');
    expect(f.invoiceNo).toBe('KA/26/501');
    expect(Number(f.grossWeightKg)).toBe(3060);
    expect(Number(f.packages)).toBe(120);
    expect(String(f.hsCode).replace(/\D/g, '')).toBe('09042211');
  });
  it('tolerates rounding of weights but not different package counts', () => {
    const m = findMismatches([
      { source: 'Invoice', fields: { grossWeightKg: 3060, packages: 120 } },
      { source: 'Packing list', fields: { grossWeightKg: 3062, packages: 121 } },
    ]);
    expect(m.map((x) => x.field)).toEqual(['packages']);
  });
  it('compares HS codes at the 6-digit heading', () => {
    expect(findMismatches([{ source: 'a', fields: { hsCode: '09042211' } }, { source: 'b', fields: { hsCode: '09042219' } }])).toEqual([]);
    expect(findMismatches([{ source: 'a', fields: { hsCode: '09042211' } }, { source: 'b', fields: { hsCode: '09103020' } }])).toHaveLength(1);
  });
  it('ignores fields present in only one source', () => {
    expect(findMismatches([{ source: 'a', fields: { packages: 10 } }, { source: 'b', fields: {} }])).toEqual([]);
  });
});
