import { afterCommit, insert, newId, now } from '../db';
import type { Actor } from './actor';
import { emitToOrgs } from './realtime';
import { notifyOrgs, type Severity } from '../modules/notifications/service';
import { deliverWebhooks } from '../modules/integrations/webhooks.service';

/**
 * Domain event bus. Every meaningful change publishes one event which fans out to:
 *  1. the activity log (audit trail per shipment / request)
 *  2. in-app notifications (+ outbound channels) for the target organisations
 *  3. realtime "changed" pushes so open screens refresh
 *  4. webhooks subscribed by the affected organisations (ERP / partner systems)
 */
export interface DomainEvent {
  type: string;
  actor: Actor;
  summary: string;
  shipmentId?: string | null;
  requestId?: string | null;
  /** Organisations that should see this change in realtime and receive webhooks. */
  audienceOrgIds: string[];
  notify?: {
    orgIds: string[];
    title: string;
    body?: string | null;
    link?: string | null;
    severity?: Severity;
    dedupeKey?: string;
  };
  data?: Record<string, unknown>;
  /** Skip writing an activity row (e.g. noisy events). */
  noActivity?: boolean;
}

export function publish(ev: DomainEvent) {
  afterCommit(() => fanOut(ev));
}

function fanOut(ev: DomainEvent) {
  const createdAt = now();
  if (!ev.noActivity) {
    insert('activity', {
      id: newId('act'),
      shipment_id: ev.shipmentId ?? null,
      request_id: ev.requestId ?? null,
      org_id: ev.actor.orgId,
      actor_label: ev.actor.label,
      source: ev.actor.source,
      type: ev.type,
      summary: ev.summary,
      data: ev.data ?? null,
      created_at: createdAt,
    });
  }
  if (ev.notify) {
    notifyOrgs(
      ev.notify.orgIds,
      {
        type: ev.type,
        title: ev.notify.title,
        body: ev.notify.body ?? ev.summary,
        link: ev.notify.link,
        severity: ev.notify.severity,
        dedupeKey: ev.notify.dedupeKey,
      },
      ev.actor.userId,
    );
  }
  const audience = [...new Set([...ev.audienceOrgIds, ev.actor.orgId])].filter((o) => o !== 'system');
  emitToOrgs(audience, 'changed', {
    type: ev.type,
    shipmentId: ev.shipmentId ?? null,
    requestId: ev.requestId ?? null,
    at: createdAt,
  });
  deliverWebhooks(audience, ev.type, {
    summary: ev.summary,
    shipment_id: ev.shipmentId ?? null,
    request_id: ev.requestId ?? null,
    actor: ev.actor.label,
    source: ev.actor.source,
    ...ev.data,
  });
}
