import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, FileStack, Globe, MapPin, MessageSquare, Phone } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { CARGO_TYPES, TRADE_LANES, categoryLabel, portLabel } from '@/lib/meta';
import { fmtDate, fmtNum } from '@/lib/format';
import type { Org } from '@/lib/types';
import { Badge, Button, Card, Empty, ErrorBox, KeyValue, PageHeader, Spinner, Stars, StatusBadge, VerifiedMark } from '@/components/ui';
import { useStartChat } from './Directory';

interface ProviderDetail extends Org {
  reviews: { rating: number; on_time: number; comment: string | null; created_at: string; exporter_name: string; shipment_ref: string }[];
  stats: { active_shipments: number; quotes_submitted: number; quotes_won: number };
}

const label = (list: readonly { id: string; label: string }[], id: string) => list.find((x) => x.id === id)?.label ?? id;

export function ProviderProfilePage() {
  const { id } = useParams();
  const { isExporter, org: me } = useAuth();
  const navigate = useNavigate();
  const chat = useStartChat();
  const { data: p, error, loading } = useApi<ProviderDetail>(`/providers/${id}`);
  if (loading) return <Spinner />;
  if (!p?.profile) return <ErrorBox error={error ?? 'Provider not found'} />;
  const pr = p.profile;

  return (
    <>
      <PageHeader
        back={<Link to="/directory" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ArrowLeft className="size-3" /> Directory</Link>}
        title={<span className="flex items-center gap-2">{p.name} <VerifiedMark verified={p.verified} /></span>}
        subtitle={<span className="inline-flex items-center gap-1"><MapPin className="size-3.5" /> {p.city}, {p.state} · <Stars rating={pr.rating} count={pr.rating_count} /></span>}
        actions={
          p.id !== me?.id && (
            <>
              <Button variant="secondary" icon={<MessageSquare className="size-4" />} onClick={() => chat(p.id)}>Message</Button>
              {isExporter && (
                <Button icon={<FileStack className="size-4" />} onClick={() => navigate(`/requests/new?provider=${p.id}&category=${pr.categories[0]}`)}>
                  Request a quote
                </Button>
              )}
            </>
          )
        }
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="About">
            <p className="text-sm text-slate-600">{p.description ?? 'No description yet.'}</p>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {pr.categories.map((c) => <Badge key={c} tone="brand">{categoryLabel(c)}</Badge>)}
              <StatusBadge status={p.verification_status} />
              {pr.api_enabled && <Badge tone="indigo">API connected</Badge>}
            </div>
          </Card>
          <Card title="Capabilities">
            <div className="space-y-4 text-sm">
              <Row title="Modes">{pr.modes.length ? pr.modes.map((m) => <Badge key={m}>{m}</Badge>) : '—'}</Row>
              <Row title="Trade lanes">{pr.trade_lanes.length ? pr.trade_lanes.map((l) => <Badge key={l} tone="sky">{label(TRADE_LANES, l)}</Badge>) : 'Domestic / all lanes'}</Row>
              <Row title="Cargo handled">{pr.cargo_types.map((c) => <Badge key={c} tone="amber">{label(CARGO_TYPES, c)}</Badge>)}</Row>
              <Row title="Ports & ICDs">{pr.ports.length ? pr.ports.map((c) => <Badge key={c}>{portLabel(c)}</Badge>) : '—'}</Row>
              <Row title="States served">{pr.service_states.length ? pr.service_states.map((s) => <Badge key={s}>{s}</Badge>) : '—'}</Row>
              <Row title="Certifications">{pr.certifications.length ? pr.certifications.map((c) => <Badge key={c} tone="emerald">{c}</Badge>) : '—'}</Row>
            </div>
          </Card>
          <Card title={`Reviews (${p.reviews.length})`} bodyClass="p-0">
            {p.reviews.length ? (
              <ul className="divide-y divide-slate-100">
                {p.reviews.map((r, i) => (
                  <li key={i} className="px-4 py-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">{r.exporter_name}</span>
                      <span className="text-amber-500">{'★'.repeat(r.rating)}<span className="text-slate-200">{'★'.repeat(5 - r.rating)}</span></span>
                    </div>
                    {r.comment && <p className="mt-1 text-sm text-slate-600">{r.comment}</p>}
                    <div className="mt-1 text-xs text-slate-400">{r.shipment_ref} · {fmtDate(r.created_at)} · {r.on_time ? 'On time' : 'Late'}</div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No platform reviews yet" />
            )}
          </Card>
        </div>
        <div className="space-y-5">
          <Card title="Track record">
            <KeyValue
              items={[
                ['Completed jobs', fmtNum(pr.completed_jobs)],
                ['On-time rate', `${Math.round(pr.on_time_rate * 100)}%`],
                ['Avg. response', `${pr.avg_response_hours} h`],
                ['Years in business', pr.years_in_business ?? '—'],
                ['Quotes won', `${p.stats.quotes_won}/${p.stats.quotes_submitted}`],
                ['Active shipments', p.stats.active_shipments],
                ...(pr.fleet_size ? ([['Fleet size', fmtNum(pr.fleet_size)]] as [string, string][]) : []),
                ...(pr.warehouse_sqft ? ([['Warehouse', fmtNum(pr.warehouse_sqft, ' sq ft')]] as [string, string][]) : []),
              ]}
            />
          </Card>
          <Card title="Contact">
            <div className="space-y-2 text-sm text-slate-600">
              {p.phone && <div className="flex items-center gap-2"><Phone className="size-4 text-slate-400" /> {p.phone}</div>}
              {p.email && <div className="flex items-center gap-2"><MessageSquare className="size-4 text-slate-400" /> {p.email}</div>}
              {p.website && <div className="flex items-center gap-2"><Globe className="size-4 text-slate-400" /> {p.website}</div>}
              {p.gstin && <div className="text-xs text-slate-400">GSTIN {p.gstin}</div>}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-2">
      <div className="text-xs text-slate-500">{title}</div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}
