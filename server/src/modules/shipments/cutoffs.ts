import { eq } from 'drizzle-orm';
import { CUTOFF_LABELS, CutoffStatus, type CutoffKind } from '@softlink/shared';
import { db, tx } from '../../db/client';
import { cutoffs } from '../../db/schema';
import type { Actor } from '../../lib/actor';
import { forbidden, notFound } from '../../lib/errors';
import { publish } from '../../platform/events';
import { getAccess, requireActive } from './access';

/** Cutoffs from the carrier booking replace the defaults; the forwarder or exporter can set them. */
export async function updateCutoff(actor: Actor, id: string, input: { dueAt: string; note?: string | null }) {
  return tx(async () => {
    const [c] = await db().select().from(cutoffs).where(eq(cutoffs.id, id)).for('update');
    if (!c) throw notFound('Cutoff');
    const a = await getAccess(actor, c.shipmentId);
    requireActive(a);
    if (!a.isExporter && !a.roles.includes('freight_forwarder') && !a.roles.includes('shipping_line')) throw forbidden('Only the exporter, forwarder or carrier can change cutoffs');
    const dueAt = new Date(input.dueAt);
    const status = c.status === 'missed' && dueAt.getTime() > Date.now() ? 'open' : c.status;
    if (status !== c.status) CutoffStatus.assert(c.status as never, status as never);
    await db().update(cutoffs).set({ dueAt, note: input.note ?? c.note, source: 'carrier', status, warnedHours: [] }).where(eq(cutoffs.id, id));
    await publish({
      type: 'cutoff.updated',
      actor,
      entity: 'cutoff',
      entityId: id,
      shipmentId: c.shipmentId,
      summary: `${CUTOFF_LABELS[c.kind as CutoffKind]} set to ${dueAt.toISOString()}`,
      data: { kind: c.kind, dueAt: dueAt.toISOString() },
    });
    return { ...c, dueAt, source: 'carrier' };
  });
}
