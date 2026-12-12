import type { NotificationType } from '@softlink/shared';
import { afterCommit, db } from '../db/client';
import { auditLog } from '../db/schema';
import { actorLabel, type Actor } from '../lib/actor';
import { newId } from '../lib/ids';
import { logger } from '../lib/logger';

/**
 * Domain event bus. `publish` writes the audit-log row inside the current transaction, then –
 * only after commit – fans out to subscribers: in-app/email notifications, realtime refresh
 * and partner webhooks. Business code never calls those directly.
 */
export interface NotifySpec {
  /** Every active user of these orgs (respecting their preferences). */
  orgIds?: string[];
  userIds?: string[];
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  severity?: 'info' | 'success' | 'warning' | 'critical';
  /** Also notify the user who caused the event (default false). */
  includeActor?: boolean;
}

export interface DomainEvent {
  id: string;
  at: string;
  type: string;
  actor: Actor;
  entity: string;
  entityId: string;
  shipmentId?: string | null;
  summary: string;
  /** Safe-to-share details (no commercial values): goes to audit log and webhooks. */
  data?: Record<string, unknown>;
  notify?: NotifySpec[];
  /** Extra orgs whose screens should refresh / webhooks should fire (besides shipment parties). */
  orgIds?: string[];
  audit?: boolean;
}

type Listener = (e: DomainEvent) => Promise<void> | void;
const listeners: Listener[] = [];
export const subscribe = (l: Listener) => listeners.push(l);

export async function publish(input: Omit<DomainEvent, 'id' | 'at'>): Promise<DomainEvent> {
  const ev: DomainEvent = { ...input, id: newId('evt'), at: new Date().toISOString() };
  if (ev.audit !== false) {
    await db().insert(auditLog).values({
      id: newId('aud'),
      actorUserId: ev.actor.userId,
      actorOrgId: ev.actor.orgId,
      actorLabel: actorLabel(ev.actor),
      source: ev.actor.source,
      action: ev.type,
      entity: ev.entity,
      entityId: ev.entityId,
      shipmentId: ev.shipmentId ?? null,
      summary: ev.summary,
      data: ev.data ?? null,
      ip: ev.actor.ip ?? null,
    });
  }
  afterCommit(async () => {
    for (const l of listeners) {
      try {
        await l(ev);
      } catch (err) {
        logger.error({ err, event: ev.type }, 'event listener failed');
      }
    }
  });
  return ev;
}
