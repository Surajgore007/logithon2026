import { all, get, run, insert, newId, now, scalar } from '../../db';
import { emitToUser } from '../../lib/realtime';
import { dispatchOutbound } from '../../lib/channels';
import type { Actor } from '../../lib/actor';

export type Severity = 'info' | 'success' | 'warning' | 'critical';

export interface NotificationInput {
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  severity?: Severity;
  /** When set, a user receives at most one notification with this key. */
  dedupeKey?: string;
}

/** Notify every user of the given organisations, optionally skipping the user who caused it. */
export function notifyOrgs(orgIds: string[], n: NotificationInput, excludeUserId?: string | null) {
  const unique = [...new Set(orgIds.filter(Boolean))];
  if (!unique.length) return 0;
  const users = all<{ id: string; name: string; email: string; phone: string | null }>(
    `SELECT id, name, email, phone FROM users WHERE org_id IN (${unique.map(() => '?').join(',')})`,
    ...unique,
  );
  let sent = 0;
  for (const u of users) {
    if (excludeUserId && u.id === excludeUserId) continue;
    if (n.dedupeKey && get('SELECT 1 FROM notifications WHERE user_id = ? AND dedupe_key = ?', u.id, n.dedupeKey)) continue;
    const row = {
      id: newId('ntf'),
      user_id: u.id,
      type: n.type,
      severity: n.severity ?? 'info',
      title: n.title,
      body: n.body ?? null,
      link: n.link ?? null,
      dedupe_key: n.dedupeKey ?? null,
      created_at: now(),
    };
    insert('notifications', row);
    emitToUser(u.id, 'notification', row);
    dispatchOutbound({ to: { userId: u.id, ...u }, severity: row.severity as Severity, title: n.title, body: n.body, link: n.link });
    sent++;
  }
  return sent;
}

export function listNotifications(actor: Actor, opts: { unreadOnly?: boolean; limit?: number }) {
  const limit = Math.min(opts.limit ?? 50, 200);
  const items = all(
    `SELECT * FROM notifications WHERE user_id = ? ${opts.unreadOnly ? 'AND read_at IS NULL' : ''}
      ORDER BY created_at DESC LIMIT ?`,
    actor.userId,
    limit,
  );
  const unread = scalar<number>('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', actor.userId);
  return { items, unread };
}

export function markRead(actor: Actor, id?: string) {
  if (id) run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL', now(), id, actor.userId);
  else run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), actor.userId);
}
