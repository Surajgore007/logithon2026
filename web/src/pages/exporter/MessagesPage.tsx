import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { Badge, Card, Empty, ErrorState, Skeleton } from '@/components/ui';
import { ThreadView, type Thread } from './ConversationsSection';

const PARTNER = { customs_broker: 'Customs Broker', transporter: 'Transporter', warehouse: 'Warehouse / CFS', forwarder: 'Forwarder / Carrier' } as const;

export function MessagesPage() {
  const q = useQuery({
    queryKey: ['messages'],
    queryFn: () => api<{ threads: Thread[]; awaitingExporter: number }>('/cr/conversations'),
    refetchInterval: LIVE_MS,
  });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const threads = q.data?.threads ?? [];
  const current = threads.find((t) => t.key === openKey) ?? threads[0];

  return (
    <Card title={`Messages${q.data ? ` (${q.data.awaitingExporter} need your reply)` : ''}`}>
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <ErrorState error={q.error} retry={() => void q.refetch()} />
      ) : threads.length === 0 ? (
        <Empty title="No messages yet">Messages, requests, clarifications and issues from your shipment partners will appear here.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,280px)_1fr]">
          <ul className="space-y-1.5" aria-label="All shipment conversations">
            {threads.map((t) => {
              const last = t.items[t.items.length - 1];
              const active = current?.key === t.key;
              return (
                <li key={`${t.shipmentId}:${t.key}`}>
                  <button
                    type="button"
                    onClick={() => setOpenKey(t.key)}
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition ${active ? 'border-[#12314f] bg-[#12314f]/[0.06]' : 'border-[#12314f]/12 hover:border-[#12314f]/35'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="mono-label truncate text-[10px] text-[#708090]">{t.shipmentRef} · {PARTNER[t.partnerType]}</span>
                      {t.awaitingExporter && <Badge tone="warning" dot>Your reply</Badge>}
                    </div>
                    <p className="mt-0.5 truncate text-sm font-medium text-[#15242e]">{t.title}</p>
                    {last && <p className="truncate text-xs text-[#41525f]">{last.authorName}: {last.body}</p>}
                  </button>
                </li>
              );
            })}
          </ul>
          {current?.shipmentId && <ThreadView key={`${current.shipmentId}:${current.key}`} shipmentId={current.shipmentId} t={current} />}
        </div>
      )}
    </Card>
  );
}
