import { Link, useSearchParams } from 'react-router-dom';
import { FileStack, MessageSquare, Ship, Users } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { useSocketEvent } from '@/context/realtime';
import { timeAgo } from '@/lib/format';
import type { Conversation } from '@/lib/types';
import { Badge, Empty, PageHeader, Spinner, cx } from '@/components/ui';
import { ChatPanel } from '@/components/ChatPanel';

const ICON = { shipment: Ship, request: FileStack, direct: Users };

export function MessagesPage() {
  const { org } = useAuth();
  const [params, setParams] = useSearchParams();
  const active = params.get('c');
  const { data, loading, reload } = useApi<Conversation[]>('/conversations');
  useSocketEvent('message', () => reload());
  const current = data?.find((c) => c.id === active);

  const title = (c: Conversation) => (c.type === 'direct' ? c.members.filter((m) => m.id !== org?.id).map((m) => m.name).join(', ') : c.title);

  return (
    <>
      <PageHeader title="Messages" subtitle="Shipment channels, quote clarifications and direct conversations with partners" />
      <div className="card grid h-[calc(100vh-190px)] min-h-[480px] grid-cols-1 overflow-hidden md:grid-cols-[320px_1fr]">
        <aside className={cx('scrollbar-thin overflow-y-auto border-r border-slate-200', active && 'hidden md:block')}>
          {loading && !data ? (
            <Spinner />
          ) : data?.length ? (
            <ul>
              {data.map((c) => {
                const Icon = ICON[c.type];
                return (
                  <li key={c.id}>
                    <button
                      onClick={() => setParams({ c: c.id })}
                      className={cx('flex w-full gap-3 border-b border-slate-100 px-4 py-3 text-left hover:bg-slate-50', active === c.id && 'bg-brand-50')}
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-slate-400" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className={cx('truncate text-sm', c.unread ? 'font-semibold text-slate-900' : 'text-slate-700')}>{title(c)}</span>
                          <span className="shrink-0 text-[11px] text-slate-400">{timeAgo(c.last_message_at ?? undefined)}</span>
                        </div>
                        <div className="truncate text-xs text-slate-500">{c.last_body ?? 'No messages yet'}</div>
                        <div className="mt-1 flex gap-1">
                          {c.unread > 0 && <Badge tone="brand">{c.unread} new</Badge>}
                          {c.open_queries > 0 && <Badge tone="amber">{c.open_queries} open quer{c.open_queries > 1 ? 'ies' : 'y'}</Badge>}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty title="No conversations yet" body="Shipment channels appear automatically. Message any provider from the directory." />
          )}
        </aside>
        <section className={cx('flex min-h-0 flex-col', !active && 'hidden md:flex')}>
          {current ? (
            <>
              <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <div className="min-w-0">
                  <button className="mr-2 text-xs text-brand-700 md:hidden" onClick={() => setParams({})}>← Back</button>
                  <span className="font-medium">{title(current)}</span>
                  <div className="truncate text-xs text-slate-500">{current.members.map((m) => m.name).join(' · ')}</div>
                </div>
                {current.shipment_id && <Link to={`/shipments/${current.shipment_id}`} className="shrink-0 text-xs font-medium text-brand-700">Open shipment →</Link>}
                {current.request_id && <Link to={`/requests/${current.request_id}`} className="shrink-0 text-xs font-medium text-brand-700">Open request →</Link>}
              </header>
              <ChatPanel conversationId={current.id} className="flex-1" onRead={reload} />
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <Empty icon={<MessageSquare className="size-8" />} title="Select a conversation" />
            </div>
          )}
        </section>
      </div>
    </>
  );
}
