import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { CR_MODES } from '@softlink/shared';
import { api } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { timeAgo } from '@/lib/format';
import type { ShipmentListItem } from '@/lib/types';
import { Badge, Button, Card, cx, Empty, ErrorState, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { milestoneTone, modeLabel } from '@/components/shipment';

const FILTERS = [
  ['all', 'All'],
  ['active', 'Active'],
  ['draft', 'Drafts'],
  ['action', 'Needs action'],
  ['completed', 'Completed'],
] as const;

export function ShipmentList() {
  const [params, setParams] = useSearchParams();
  const filter = params.get('status') ?? 'all';
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState('');
  const q = useQuery({ queryKey: ['shipments'], queryFn: () => api<ShipmentListItem[]>('/cr/shipments'), refetchInterval: LIVE_MS });
  const needle = search.trim().toLowerCase();
  const rows = (q.data ?? []).filter((s) => {
    const okStatus = filter === 'all' ? true : filter === 'action' ? s.openRequests + s.correctionsRequested > 0 : s.status === filter;
    const okMode = !mode || s.mode === mode;
    const okSearch =
      !needle ||
      s.ref.toLowerCase().includes(needle) ||
      (s.goodsDescription ?? '').toLowerCase().includes(needle) ||
      (s.destCountry ?? '').toLowerCase().includes(needle) ||
      (s.broker ?? '').toLowerCase().includes(needle);
    return okStatus && okMode && okSearch;
  });
  return (
    <div>
      <PageHeader
        title="Shipments"
        actions={
          <Link to="/shipments/new">
            <Button>
              <Plus className="size-4" /> Create new shipment
            </Button>
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="tablist">
          {FILTERS.map(([k, l]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={filter === k}
              onClick={() => setParams(k === 'all' ? {} : { status: k })}
              className={cx('cursor-pointer rounded-full border px-3.5 py-1.5 font-mono text-[11px] font-medium tracking-wider uppercase transition', filter === k ? 'border-[#12314f] bg-[#12314f] text-[#fbf9f3]' : 'border-[#12314f]/20 bg-[#fbf9f3] text-[#41525f] hover:border-[#12314f]')}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ref, goods, destination, broker…"
            className="w-60"
            aria-label="Search shipments"
          />
          <Select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Filter by transport mode" className="w-40">
            <option value="">All modes</option>
            {CR_MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {q.isLoading && <Spinner />}
      {q.isError && <ErrorState error={q.error} retry={() => void q.refetch()} />}
      {q.data && q.data.length === 0 && (
        <Card>
          <Empty title="No shipments yet. Create your first shipment." action={<Link to="/shipments/new"><Button>Create new shipment</Button></Link>} />
        </Card>
      )}
      {q.data && q.data.length > 0 && rows.length === 0 && <Empty title="No shipments match this filter" />}
      {rows.length > 0 && (
        <ul className="space-y-2">
          {rows.map((s) => {
            const sb = s.customs.find((c) => c.type === 'sb_filing');
            const leo = s.customs.find((c) => c.type === 'leo');
            return (
              <li key={s.id}>
                <Link to={`/shipments/${s.id}`} className="block rounded-2xl border border-[#12314f]/10 bg-[#fbf9f3] p-4 shadow-[0_1px_2px_rgba(21,36,46,0.04)] transition hover:-translate-y-0.5 hover:border-[#12314f]/25 hover:shadow-md">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-[#0a1e32]">{s.ref}</span>
                    {s.status === 'draft' ? <Badge>Draft</Badge> : s.status === 'completed' ? <Badge tone="success" dot>Completed</Badge> : <Badge tone="info" dot>Active</Badge>}
                    {s.openRequests > 0 && <Badge tone="warning">{s.openRequests} open request{s.openRequests > 1 ? 's' : ''}</Badge>}
                    {s.correctionsRequested > 0 && <Badge tone="warning">Correction requested</Badge>}
                    {sb && sb.status !== 'not_started' && <Badge tone={milestoneTone(sb.status)}>SB: {sb.label}</Badge>}
                    {leo?.status === 'issued' && <Badge tone="success">LEO issued (broker reported)</Badge>}
                  </div>
                  <p className="mt-1.5 text-sm font-medium text-slate-800">
                    {s.goodsDescription ?? 'No goods description yet'}
                    <span className="font-normal text-slate-500"> · {[s.originCountry, s.destCountry].filter(Boolean).join(' → ') || 'route not set'}{s.mode ? ` · ${modeLabel(s.mode)}` : ''}</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {s.broker ? `Broker: ${s.broker}` : 'No broker assigned'} · {s.documents} document{s.documents === 1 ? '' : 's'}
                    {s.lastEvent ? ` · ${s.lastEvent.summary} (${timeAgo(s.lastEvent.at)})` : ` · edited ${timeAgo(s.updatedAt)}`}
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
