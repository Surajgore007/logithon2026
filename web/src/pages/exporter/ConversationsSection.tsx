import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, MessageSquare } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { LIVE_MS } from '@/lib/hooks';
import { useOpenDoc } from '@/components/shipment';
import { Badge, Button, Card, Empty, ErrorState, Notice, Skeleton, Textarea } from '@/components/ui';

export type Item = { id: string; kind: string; authorType: string; authorName: string; body: string; title?: string | null; status?: string | null; at: string; attachment?: { id: string; title: string; filename: string } };
export type Thread = {
  key: string;
  partnerType: 'customs_broker' | 'transporter' | 'warehouse' | 'forwarder';
  partnerName: string;
  replyPath: string | null;
  replyKind: 'message' | 'request_reply';
  title: string;
  status: string;
  awaitingExporter: boolean;
  lastAt: string | null;
  items: Item[];
  shipmentId?: string;
  shipmentRef?: string;
  shipmentTitle?: string | null;
};

const PARTNER = { customs_broker: 'Customs Broker', transporter: 'Transporter', warehouse: 'Warehouse / CFS', forwarder: 'Forwarder / Carrier' } as const;
const KIND: Record<string, string> = { clarification: 'Clarification request', issue: 'Issue reported', request: 'Request', status: 'Status' };

/**
 * One inbox for every conversation on the shipment: broker requests and customs queries,
 * transporter messages / clarifications / issues, warehouse and forwarder messages.
 */
export function ConversationsSection({ shipmentId }: { shipmentId: string }) {
  const q = useQuery({
    queryKey: ['conversations', shipmentId],
    queryFn: () => api<{ threads: Thread[]; awaitingExporter: number }>(`/cr/shipments/${shipmentId}/conversations`),
    refetchInterval: LIVE_MS,
  });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const threads = q.data?.threads ?? [];
  const current = threads.find((t) => t.key === openKey) ?? threads[0];

  return (
    <Card
      id="conversations"
      title={`Conversations & requests${q.data ? ` (${q.data.awaitingExporter} need your reply)` : ''}`}
    >
      {q.isLoading ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <ErrorState error={q.error} retry={() => void q.refetch()} />
      ) : threads.length === 0 ? (
        <Empty title="No conversations yet">Requests, clarifications, issues and messages from your broker, transporter, warehouse and forwarder will all appear here.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,260px)_1fr]">
          <ul className="space-y-1.5" aria-label="Threads">
            {threads.map((t) => {
              const last = t.items[t.items.length - 1];
              const active = current?.key === t.key;
              return (
                <li key={t.key}>
                  <button
                    type="button"
                    onClick={() => setOpenKey(t.key)}
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition ${active ? 'border-[#12314f] bg-[#12314f]/[0.06]' : 'border-[#12314f]/12 hover:border-[#12314f]/35'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="mono-label truncate text-[10px] text-[#708090]">{PARTNER[t.partnerType]}</span>
                      {t.awaitingExporter && <Badge tone="warning" dot>Your reply</Badge>}
                    </div>
                    <p className="mt-0.5 truncate text-sm font-medium text-[#15242e]">{t.title}</p>
                    {last && <p className="truncate text-xs text-[#41525f]">{last.authorName}: {last.body}</p>}
                  </button>
                </li>
              );
            })}
          </ul>
          {current && <ThreadView key={current.key} shipmentId={shipmentId} t={current} />}
        </div>
      )}
    </Card>
  );
}

export function ThreadView({ shipmentId, t }: { shipmentId: string; t: Thread }) {
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const openDoc = useOpenDoc('exporter', shipmentId);
  const reply = useMutation({
    mutationFn: () => api(t.replyPath!, { method: 'POST', body: t.replyKind === 'request_reply' ? { body } : { body, kind: 'message' } }),
    onSuccess: () => {
      setBody('');
      void qc.invalidateQueries({ queryKey: ['conversations', shipmentId] });
      void qc.invalidateQueries({ queryKey: ['messages'] });
      void qc.invalidateQueries({ queryKey: ['shipment', shipmentId] });
      void qc.invalidateQueries({ queryKey: ['overview'] });
      void qc.invalidateQueries({ queryKey: ['shipments'] });
    },
  });
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-[#12314f]/12 bg-[#fbf9f3]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#12314f]/10 px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-[#15242e]">{t.title}</p>
          <p className="text-xs text-[#708090]">{PARTNER[t.partnerType]} · {t.partnerName}</p>
          {t.shipmentRef && <Link className="mt-1 inline-block text-xs font-medium text-[#1a6870] underline" to={`/shipments/${shipmentId}`}>Shipment {t.shipmentRef}{t.shipmentTitle ? ` · ${t.shipmentTitle}` : ''}</Link>}
        </div>
        <Badge tone={t.status === 'resolved' || t.status === 'completed' ? 'success' : 'neutral'}>{t.status.replace(/_/g, ' ')}</Badge>
      </div>
      <ol className="max-h-[420px] space-y-3 overflow-y-auto px-4 py-3">
        {t.items.map((m) => {
          const mine = m.authorType === 'exporter';
          return (
            <li key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm ${mine ? 'bg-[#12314f] text-[#fbf9f3]' : m.kind === 'issue' ? 'border border-[#a44034]/30 bg-[#a44034]/[0.06] text-[#15242e]' : m.kind === 'clarification' || m.kind === 'request' ? 'border border-[#99712f]/35 bg-[#99712f]/[0.08] text-[#15242e]' : 'border border-[#12314f]/12 bg-white text-[#15242e]'}`}>
                <p className={`mb-1 text-[11px] ${mine ? 'text-[#f4f1e9]/70' : 'text-[#708090]'}`}>
                  {m.authorName}
                  {KIND[m.kind] && ` · ${KIND[m.kind]}`}
                  {m.status && m.kind !== 'status' && ` · ${m.status.replace(/_/g, ' ')}`} · {fmtDateTime(m.at)}
                </p>
                {m.title && <p className="font-medium">{m.title}</p>}
                <p className="whitespace-pre-wrap">{m.body}</p>
                {m.attachment && (
                  <button type="button" className={`mt-2 inline-flex items-center gap-1.5 text-xs underline ${mine ? 'text-[#fbf9f3]' : 'text-[#1a6870]'}`} onClick={() => void openDoc(m.attachment!, 'inline')}>
                    <FileText className="size-3.5" /> {m.attachment.title || m.attachment.filename}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {t.replyPath ? (
        <form
          className="space-y-2 border-t border-[#12314f]/10 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (body.trim()) reply.mutate();
          }}
        >
          {reply.isError && <Notice tone="danger">{errorMessage(reply.error)}</Notice>}
          <Textarea aria-label="Reply" rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder={`Reply to ${t.partnerName}…`} maxLength={4000} />
          <div className="flex justify-end">
            <Button type="submit" size="sm" loading={reply.isPending} disabled={!body.trim()}>
              <MessageSquare className="size-3.5" /> Send reply
            </Button>
          </div>
        </form>
      ) : (
        <p className="border-t border-[#12314f]/10 px-4 py-3 text-xs text-[#708090]">This conversation is closed.</p>
      )}
    </div>
  );
}
