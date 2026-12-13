import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { fmtDate, fmtDateTime, timeAgo } from '@/lib/format';
import { modeLabel, sourceLabel } from '@/components/shipment';
import { Badge, Button, Card, CardSkeleton, Empty, ErrorState, Field, Input, PageHeader, Select, cx } from '@/components/ui';

interface Stat { n: number; avg: number | null; median: number | null; insufficient: boolean }
interface Attention { shipmentId: string; ref: string; category: string; title: string; detail: string; since: string | null }
interface Ops {
  filterOptions: { destinations: string[]; partners: { email: string; name: string }[] };
  totals: { total: number; draft: number; active: number; completed: number; cancelled: number; needingAttention: number };
  byMode: { key: string; n: number }[];
  byDestination: { key: string; n: number }[];
  stageDurationsDays: (Stat & { key: string })[];
  longStages: { key: string; median: number; slowCount: number }[];
  partnerResponseHours: Stat;
  pendingPartnerResponses: number;
  openBrokerRequests: number;
  unacknowledgedHandovers: number;
  disputes: number;
  openTransportIssues: number;
  attention: Attention[];
  recentActivity: { id: string; shipmentId: string; ref: string; at: string; summary: string; actorRole: string; source: string }[];
  minSample: number;
  definitions: Record<string, string>;
}
interface PartnerRow {
  kind: string; name: string; email: string; assigned: number; accepted: number; rejected: number; completed: number; withdrawn: number; pending: number;
  responseHours: Stat; updateEntryLagHours: Stat; milestonesReported: number; milestonesWithEvidence: number; handoversReported: number; handoverAckHours: Stat; disputes: number; documentsUploaded: number; enoughData: boolean;
}

const STAGE_LABEL: Record<string, string> = {
  created_to_pickup: 'Shipment created → cargo picked up',
  pickup_to_leo: 'Picked up → LEO reported',
  leo_to_departure: 'LEO reported → departed',
  departure_to_arrival: 'Departed → arrived',
};
const CATEGORY: Record<string, { label: string; tone: 'danger' | 'warning' | 'info' }> = {
  dispute: { label: 'Dispute / discrepancy', tone: 'danger' },
  overdue: { label: 'Overdue', tone: 'danger' },
  delay: { label: 'Delay reported', tone: 'warning' },
  transport_issue: { label: 'Transport issue', tone: 'warning' },
  customs_request: { label: 'Broker request', tone: 'warning' },
  unacknowledged_handover: { label: 'Handover to acknowledge', tone: 'warning' },
  partner_unresponsive: { label: 'Partner not responding', tone: 'info' },
  missing_info: { label: 'Missing information', tone: 'info' },
};
const KIND: Record<string, string> = { broker: 'Customs broker', transporter: 'Road transporter', warehouse: 'Warehouse / CFS', forwarder: 'Forwarder / carrier' };

function StatValue({ s, unit, minSample }: { s: Stat; unit: string; minSample: number }) {
  if (s.insufficient) return <span className="text-xs text-slate-500" title={`Needs at least ${minSample} observations`}>Not enough data (n={s.n})</span>;
  return (
    <span>
      <b className="text-slate-900">{s.median}</b> <span className="text-xs text-slate-500">{unit} median · avg {s.avg} · n={s.n}</span>
    </span>
  );
}

function Bars({ rows, label }: { rows: { key: string; n: number }[]; label: (k: string) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length) return <p className="text-sm text-slate-500">No shipments match.</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.key} className="text-sm">
          <div className="flex justify-between text-xs text-slate-600"><span>{label(r.key)}</span><span className="font-medium text-slate-900">{r.n}</span></div>
          <div className="mt-1 h-2 rounded-full bg-slate-100" aria-hidden>
            <div className="h-2 rounded-full bg-[#1f4b8f]" style={{ width: `${(r.n / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

const Tile = ({ label, value, tone, to }: { label: string; value: number; tone?: 'warn'; to?: string }) => {
  const inner = (
    <div className={cx('rounded-xl border bg-white p-4', tone === 'warn' && value > 0 ? 'border-amber-300' : 'border-slate-200')}>
      <p className="text-xs text-slate-500">{label}</p>
      <p className={cx('mt-1 font-display text-2xl font-semibold', tone === 'warn' && value > 0 ? 'text-amber-700' : 'text-[#0b1324]')}>{value}</p>
    </div>
  );
  return to ? <Link to={to}>{inner}</Link> : inner;
};

export function AnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'partners' ? 'partners' : 'operations';
  const filters = useMemo(() => Object.fromEntries(['from', 'to', 'destination', 'mode', 'status', 'partner', 'exception'].map((k) => [k, params.get(k) ?? ''])), [params]);
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const ops = useQuery({ queryKey: ['analytics', qs], queryFn: () => api<Ops>(`/cr/analytics${qs ? `?${qs}` : ''}`), enabled: tab === 'operations' });
  const pqs = new URLSearchParams(Object.entries({ from: filters.from, to: filters.to }).filter(([, v]) => v) as [string, string][]).toString();
  const partners = useQuery({ queryKey: ['analytics-partners', pqs], queryFn: () => api<{ partners: PartnerRow[]; minSample: number; definitions: Record<string, string> }>(`/cr/analytics/partners${pqs ? `?${pqs}` : ''}`), enabled: tab === 'partners' });
  const setF = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const [kindFilter, setKindFilter] = useState('');
  const active = Object.entries(filters).filter(([k, v]) => v && (tab === 'operations' || k === 'from' || k === 'to')).length;

  return (
    <div className="space-y-5">
      <PageHeader title="Insights" subtitle="Computed only from what you and your partners have recorded. Partner-reported times are not independently verified." />
      <div className="flex gap-1 rounded-lg bg-slate-100 p-1 text-sm" role="tablist">
        {(['operations', 'partners'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} type="button" onClick={() => setF('tab', t === 'partners' ? 'partners' : '')} className={cx('flex-1 rounded-md px-3 py-1.5 font-medium sm:flex-none', tab === t ? 'bg-white text-[#0b1324] shadow-sm' : 'text-slate-600 hover:text-slate-900')}>
            {t === 'operations' ? 'Operations' : 'Partner performance'}
          </button>
        ))}
      </div>

      <Card>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
          <Field label="From">{(id) => <Input id={id} type="date" value={filters.from} onChange={(e) => setF('from', e.target.value)} />}</Field>
          <Field label="To">{(id) => <Input id={id} type="date" value={filters.to} onChange={(e) => setF('to', e.target.value)} />}</Field>
          {tab === 'operations' && (
            <>
              <Field label="Destination">{(id) => <Select id={id} value={filters.destination} onChange={(e) => setF('destination', e.target.value)}><option value="">All</option>{ops.data?.filterOptions.destinations.map((d) => <option key={d} value={d}>{d}</option>)}</Select>}</Field>
              <Field label="Mode">{(id) => <Select id={id} value={filters.mode} onChange={(e) => setF('mode', e.target.value)}><option value="">All</option>{['sea', 'air', 'road', 'other'].map((m) => <option key={m} value={m}>{modeLabel(m) || m}</option>)}</Select>}</Field>
              <Field label="Status">{(id) => <Select id={id} value={filters.status} onChange={(e) => setF('status', e.target.value)}><option value="">All</option>{['draft', 'active', 'completed', 'cancelled'].map((m) => <option key={m} value={m}>{m[0]!.toUpperCase() + m.slice(1)}</option>)}</Select>}</Field>
              <Field label="Partner">{(id) => <Select id={id} value={filters.partner} onChange={(e) => setF('partner', e.target.value)}><option value="">All</option>{ops.data?.filterOptions.partners.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</Select>}</Field>
              <Field label="Exception">{(id) => <Select id={id} value={filters.exception} onChange={(e) => setF('exception', e.target.value)}><option value="">All</option>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>}</Field>
            </>
          )}
        </div>
        {active > 0 && <Button size="sm" variant="ghost" className="mt-3" onClick={() => setParams(tab === 'partners' ? { tab: 'partners' } : {}, { replace: true })}>Clear filters</Button>}
      </Card>

      {tab === 'operations' && (
        <>
          {ops.isLoading && <CardSkeleton />}
          {ops.isError && <ErrorState error={ops.error} retry={() => void ops.refetch()} />}
          {ops.data && ops.data.totals.total === 0 && (
            <Empty title={active ? 'No shipments match these filters' : 'No shipments yet'} action={!active ? <Link to="/shipments/new"><Button>Create a shipment</Button></Link> : undefined}>
              Insights appear once shipments and partner updates are recorded.
            </Empty>
          )}
          {ops.data && ops.data.totals.total > 0 && (() => {
            const d = ops.data;
            return (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  <Tile label="Shipments" value={d.totals.total} />
                  <Tile label="Active" value={d.totals.active} />
                  <Tile label="Completed" value={d.totals.completed} />
                  <Tile label="Drafts" value={d.totals.draft} />
                  <Tile label="Need attention" value={d.totals.needingAttention} tone="warn" />
                  <Tile label="Awaiting partner reply" value={d.pendingPartnerResponses} tone="warn" />
                </div>

                <Card title={`What needs attention (${d.attention.length})`}>
                  {d.attention.length === 0 ? (
                    <p className="text-sm text-slate-600">Nothing needs attention right now.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {d.attention.slice(0, 40).map((x, i) => (
                        <li key={i} className="py-2.5">
                          <Link to={`/shipments/${x.shipmentId}`} className="flex flex-wrap items-start justify-between gap-2 hover:bg-slate-50">
                            <div className="min-w-0">
                              <p className="text-sm text-slate-900"><span className="font-mono text-xs font-semibold">{x.ref}</span> · {x.title}</p>
                              <p className="text-xs text-slate-600">{x.detail}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge tone={CATEGORY[x.category]?.tone ?? 'neutral'}>{CATEGORY[x.category]?.label ?? x.category}</Badge>
                              {x.since && <span className="text-xs text-slate-500">{/^\d{4}-\d{2}-\d{2}$/.test(x.since) ? fmtDate(x.since) : timeAgo(x.since)}</span>}
                            </div>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                <div className="grid gap-5 lg:grid-cols-2">
                  <Card title="Time between stages">
                    <ul className="space-y-2.5 text-sm">
                      {d.stageDurationsDays.map((s) => (
                        <li key={s.key} className="flex flex-wrap justify-between gap-2">
                          <span className="text-slate-700">{STAGE_LABEL[s.key]}</span>
                          <StatValue s={s} unit="days" minSample={d.minSample} />
                        </li>
                      ))}
                    </ul>
                    {d.longStages.length > 0 && (
                      <div className="mt-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                        {d.longStages.map((l) => <p key={l.key}>{l.slowCount} shipment(s) took more than twice the median ({l.median} days) for “{STAGE_LABEL[l.key]}”.</p>)}
                      </div>
                    )}
                    <p className="mt-3 text-xs text-slate-500">{d.definitions.stageDurationsDays}</p>
                  </Card>
                  <Card title="Open items">
                    <dl className="grid grid-cols-2 gap-3 text-sm">
                      {([
                        ['Partner response time', <StatValue key="r" s={d.partnerResponseHours} unit="h" minSample={d.minSample} />],
                        ['Open broker requests', d.openBrokerRequests],
                        ['Handovers to acknowledge', d.unacknowledgedHandovers],
                        ['Disputed handovers', d.disputes],
                        ['Open transport issues', d.openTransportIssues],
                      ] as [string, React.ReactNode][]).map(([k, v]) => (
                        <div key={k}>
                          <dt className="text-xs text-slate-500">{k}</dt>
                          <dd className="font-medium text-slate-900">{v}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-3 text-xs text-slate-500">{d.definitions.partnerResponseHours}</p>
                  </Card>
                  <Card title="By mode"><Bars rows={d.byMode} label={(k) => modeLabel(k) || k} /></Card>
                  <Card title="By destination"><Bars rows={d.byDestination} label={(k) => k} /></Card>
                </div>

                <Card title="Recent activity">
                  {d.recentActivity.length === 0 ? <p className="text-sm text-slate-500">No activity yet.</p> : (
                    <ul className="divide-y divide-slate-100">
                      {d.recentActivity.map((e) => (
                        <li key={e.id} className="py-2 text-sm">
                          <Link to={`/shipments/${e.shipmentId}#activity`} className="block hover:bg-slate-50">
                            <span className="font-mono text-xs font-semibold">{e.ref}</span> · {e.summary}
                            <span className="block text-xs text-slate-500">{e.actorRole} · {sourceLabel(e.source)} · {fmtDateTime(e.at)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </>
            );
          })()}
        </>
      )}

      {tab === 'partners' && (
        <>
          {partners.isLoading && <CardSkeleton />}
          {partners.isError && <ErrorState error={partners.error} retry={() => void partners.refetch()} />}
          {partners.data && partners.data.partners.length === 0 && <Empty title="No partners yet">Partner performance appears after you invite a customs broker, transporter, warehouse or forwarder to a shipment.</Empty>}
          {partners.data && partners.data.partners.length > 0 && (
            <Card
              title="Partners you have worked with"
              actions={
                <Select aria-label="Partner type" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
                  <option value="">All types</option>
                  {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              }
            >
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr className="border-b border-slate-100">
                      <th className="py-2 pr-3 font-medium">Partner</th>
                      <th className="py-2 pr-3 font-medium">Assignments</th>
                      <th className="py-2 pr-3 font-medium">Response time</th>
                      <th className="py-2 pr-3 font-medium">Update entry delay</th>
                      <th className="py-2 pr-3 font-medium">Updates / with evidence</th>
                      <th className="py-2 pr-3 font-medium">Handover ack time</th>
                      <th className="py-2 pr-3 font-medium">Disputes</th>
                      <th className="py-2 font-medium">Docs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {partners.data.partners.filter((p) => !kindFilter || p.kind === kindFilter).map((p) => (
                      <tr key={`${p.kind}${p.email}`} className="border-b border-slate-50 align-top">
                        <td className="py-2.5 pr-3">
                          <p className="font-medium text-slate-900">{p.name}</p>
                          <p className="text-xs text-slate-500">{KIND[p.kind]} · {p.email}</p>
                          {!p.enoughData && <Badge>Few shipments – compare with care</Badge>}
                        </td>
                        <td className="py-2.5 pr-3 text-xs text-slate-700">
                          {p.assigned} total<br />{p.accepted} accepted · {p.rejected} rejected<br />{p.completed} completed{p.pending ? ` · ${p.pending} pending` : ''}{p.withdrawn ? ` · ${p.withdrawn} withdrawn` : ''}
                        </td>
                        <td className="py-2.5 pr-3"><StatValue s={p.responseHours} unit="h" minSample={partners.data!.minSample} /></td>
                        <td className="py-2.5 pr-3">{p.kind === 'broker' ? <span className="text-xs text-slate-400">n/a</span> : <StatValue s={p.updateEntryLagHours} unit="h" minSample={partners.data!.minSample} />}</td>
                        <td className="py-2.5 pr-3 text-xs">{p.kind === 'broker' ? <span className="text-slate-400">n/a</span> : `${p.milestonesReported} / ${p.milestonesWithEvidence}`}</td>
                        <td className="py-2.5 pr-3">{['transporter', 'warehouse'].includes(p.kind) ? <StatValue s={p.handoverAckHours} unit="h" minSample={partners.data!.minSample} /> : <span className="text-xs text-slate-400">n/a</span>}</td>
                        <td className="py-2.5 pr-3 text-xs">{['transporter', 'warehouse'].includes(p.kind) ? `${p.disputes} of ${p.handoversReported}` : <span className="text-slate-400">n/a</span>}</td>
                        <td className="py-2.5 text-xs">{p.documentsUploaded}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 space-y-1 text-xs text-slate-500">
                {Object.entries(partners.data.definitions).map(([k, v]) => <p key={k}>{v}</p>)}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
