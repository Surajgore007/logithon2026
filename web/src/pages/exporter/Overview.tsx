import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { AlertTriangle, FileEdit, PackageCheck, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { fmtDateTime, timeAgo } from '@/lib/format';
import { useAuth } from '@/context/auth';
import { Badge, Button, Card, Empty, ErrorState, PageHeader, Spinner } from '@/components/ui';
import { sourceLabel } from '@/components/shipment';

interface Ev {
  id: string;
  shipmentId: string;
  ref: string;
  at: string;
  actorName: string;
  actorType: string;
  summary: string;
  source: string;
  exporterActionRequired: boolean;
}
interface OverviewData {
  counts: { active: number; drafts: number; needAction: number };
  needAction: { id: string; ref: string; goods: string | null; openRequests: number; correctionsRequested: number }[];
  brokerUpdates: Ev[];
  recentActivity: Ev[];
  documentsNeedingAttention: { id: string; shipmentId: string; ref: string; title: string; note: string | null; version: number }[];
  drafts: { id: string; ref: string; goods: string | null; updatedAt: string }[];
}

const NewButton = () => (
  <Link to="/shipments/new">
    <Button>
      <Plus className="size-4" /> Create new shipment
    </Button>
  </Link>
);

function EventList({ events, empty }: { events: Ev[]; empty: string }) {
  if (!events.length) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {events.map((e) => (
        <li key={e.id} className="py-2">
          <Link to={`/shipments/${e.shipmentId}#activity`} className="block hover:bg-slate-50">
            <p className="text-sm text-slate-900">
              <span className="font-medium">{e.ref}</span> · {e.summary}
            </p>
            <p className="text-xs text-slate-500">
              {e.actorName} · {sourceLabel(e.source, e.actorType)} · <span title={fmtDateTime(e.at)}>{timeAgo(e.at)}</span>
              {e.exporterActionRequired && <> · <span className="text-amber-800">action needed</span></>}
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function Overview() {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['overview'], queryFn: () => api<OverviewData>('/cr/overview'), refetchInterval: LIVE_MS });
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const d = q.data!;
  const nothing = d.counts.active + d.counts.drafts === 0;
  return (
    <div>
      <PageHeader title={`Welcome, ${me?.name.split(' ')[0] ?? ''}`} subtitle={me?.org.name} actions={!nothing && <NewButton />} />
      {nothing ? (
        <Card>
          <Empty title="No shipments yet. Create your first shipment." action={<NewButton />}>
            Enter the shipment details once, upload your invoice and packing list, and invite your Customs Broker to a shared workspace for that shipment.
          </Empty>
        </Card>
      ) : (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {(
              [
                ['Active shipments', d.counts.active, '/shipments?status=active', PackageCheck, 'text-[#2f7d5c] bg-[#2f7d5c]/10'],
                ['Drafts', d.counts.drafts, '/shipments?status=draft', FileEdit, 'text-[#12314f] bg-[#12314f]/[0.08]'],
                ['Need your action', d.counts.needAction, '/shipments?status=action', AlertTriangle, d.counts.needAction > 0 ? 'text-[#99712f] bg-[#99712f]/12' : 'text-[#708090] bg-[#ece6d8]'],
              ] as const
            ).map(([label, n, to, Icon, iconCls]) => (
              <Link
                key={label}
                to={to}
                className="group flex items-center justify-between rounded-2xl border border-[#12314f]/10 bg-[#fbf9f3] p-5 shadow-[0_1px_2px_rgba(21,36,46,0.05),0_8px_20px_-14px_rgba(21,36,46,0.1)] transition hover:-translate-y-0.5 hover:border-[#12314f]/25"
              >
                <div>
                  <p className="mono-label text-[10px] text-[#708090]">{label}</p>
                  <p className="mt-1.5 font-display text-3xl font-normal tracking-tight text-[#0a1e32]">{n}</p>
                </div>
                <span className={`grid size-11 place-items-center rounded-xl ${iconCls}`}>
                  <Icon className="size-5" />
                </span>
              </Link>
            ))}
          </div>

          {(d.needAction.length > 0 || d.documentsNeedingAttention.length > 0) && (
            <Card title="Needs your action">
              <ul className="space-y-2">
                {d.needAction.map((s) => (
                  <li key={s.id}>
                    <Link to={`/shipments/${s.id}#requests`} className="flex flex-wrap items-center gap-2 text-sm hover:underline">
                      <span className="font-medium">{s.ref}</span>
                      <span className="text-slate-600">{s.goods}</span>
                      {s.openRequests > 0 && <Badge tone="warning">{s.openRequests} open request{s.openRequests > 1 ? 's' : ''}</Badge>}
                      {s.correctionsRequested > 0 && <Badge tone="warning">{s.correctionsRequested} correction{s.correctionsRequested > 1 ? 's' : ''} requested</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
              {d.documentsNeedingAttention.length > 0 && (
                <div className="mt-3 border-t border-slate-100 pt-3">
                  <p className="mb-1 text-xs font-semibold text-slate-500 uppercase">Documents needing attention</p>
                  <ul className="space-y-1">
                    {d.documentsNeedingAttention.map((doc) => (
                      <li key={doc.id} className="text-sm">
                        <Link to={`/shipments/${doc.shipmentId}#documents`} className="hover:underline">
                          <b>{doc.ref}</b> · {doc.title} (v{doc.version}) – correction requested{doc.note ? `: ${doc.note}` : ''}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          )}

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Customs Broker updates">
              <EventList events={d.brokerUpdates} empty="No broker updates yet. They appear here once your broker reviews documents or reports customs progress." />
            </Card>
            <Card title="Recent activity">
              <EventList events={d.recentActivity} empty="No activity yet." />
            </Card>
          </div>

          {d.drafts.length > 0 && (
            <Card title="Drafts">
              <ul className="divide-y divide-slate-100">
                {d.drafts.map((s) => (
                  <li key={s.id} className="flex items-center justify-between py-2 text-sm">
                    <Link to={`/shipments/${s.id}`} className="hover:underline">
                      <b>{s.ref}</b> · {s.goods ?? 'No goods description yet'}
                    </Link>
                    <span className="text-xs text-slate-500">edited {timeAgo(s.updatedAt)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </motion.div>
      )}
    </div>
  );
}
