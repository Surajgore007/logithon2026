import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertOctagon, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { useRealtime } from '@/context/realtime';
import { useApi } from '@/hooks/useApi';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import type { Notification } from '@/lib/types';
import { Button, Card, Empty, PageHeader, Spinner, Tabs, cx } from '@/components/ui';

const ICON = { info: Info, success: CheckCircle2, warning: AlertTriangle, critical: AlertOctagon };
const TONE = { info: 'text-sky-600', success: 'text-emerald-600', warning: 'text-amber-500', critical: 'text-rose-600' };

export function NotificationsPage() {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const { refreshUnread } = useRealtime();
  const { data, loading, reload } = useApi<{ items: Notification[]; unread: number }>(`/notifications?limit=200${filter === 'unread' ? '&unread=true' : ''}`);
  const navigate = useNavigate();
  useRealtimeRefresh(reload);

  const open = async (n: Notification) => {
    if (!n.read_at) await api(`/notifications/${n.id}/read`, { method: 'POST' });
    refreshUnread();
    if (n.link) navigate(n.link);
    else reload();
  };

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle="Updates, reminders and exceptions from all your shipments"
        actions={<Button variant="secondary" onClick={async () => { await api('/notifications/read-all', { method: 'POST' }); refreshUnread(); reload(); }}>Mark all read</Button>}
      />
      <Tabs tabs={[{ id: 'all', label: 'All' }, { id: 'unread', label: `Unread${data ? ` (${data.unread})` : ''}` }]} value={filter} onChange={setFilter} />
      <Card className="mt-4" bodyClass="p-0">
        {loading && !data ? (
          <Spinner />
        ) : data?.items.length ? (
          <ul className="divide-y divide-slate-100">
            {data.items.map((n) => {
              const Icon = ICON[n.severity];
              return (
                <li key={n.id}>
                  <button onClick={() => open(n)} className={cx('flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50', !n.read_at && 'bg-brand-50/40')}>
                    <Icon className={cx('mt-0.5 size-4 shrink-0', TONE[n.severity])} />
                    <div className="min-w-0 flex-1">
                      <div className={cx('text-sm', !n.read_at ? 'font-semibold text-slate-900' : 'text-slate-700')}>{n.title}</div>
                      {n.body && <div className="mt-0.5 text-xs text-slate-500">{n.body}</div>}
                    </div>
                    <span className="shrink-0 text-xs text-slate-400">{timeAgo(n.created_at)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty title="You're all caught up" />
        )}
      </Card>
    </>
  );
}

/** Refetch the list whenever a new notification arrives over the socket. */
function useRealtimeRefresh(reload: () => void) {
  const { unreadNotifications } = useRealtime();
  const first = useRef(true);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    reloadRef.current();
  }, [unreadNotifications]);
}
