import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertOctagon, Plane, Plus, Ship, Truck } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { portLabel } from '@/lib/meta';
import { fmtDate, timeAgo } from '@/lib/format';
import type { Shipment } from '@/lib/types';
import { Button, Card, Empty, ErrorBox, Input, PageHeader, Progress, Spinner, StatusBadge, Tabs } from '@/components/ui';

export const ModeIcon = ({ mode, className = 'size-4' }: { mode: string; className?: string }) =>
  mode === 'air' ? <Plane className={className} /> : mode === 'road' ? <Truck className={className} /> : <Ship className={className} />;

export function ShipmentsPage() {
  const { isExporter } = useAuth();
  const [status, setStatus] = useState('active');
  const [q, setQ] = useState('');
  const qs = new URLSearchParams({ ...(status && { status }), ...(q && { q }) }).toString();
  const { data, loading, error } = useApi<Shipment[]>(`/shipments?${qs}`, { live: (e) => !!e.shipmentId });

  return (
    <>
      <PageHeader
        title="Shipments"
        subtitle={isExporter ? 'Every export shipment and the partners working on it' : 'Shipments where you are a service partner'}
        actions={isExporter && <Link to="/shipments/new"><Button icon={<Plus className="size-4" />}>New shipment</Button></Link>}
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs
          tabs={[
            { id: 'active', label: 'Active' },
            { id: 'in_transit', label: 'In transit' },
            { id: 'delivered', label: 'Delivered' },
            { id: '', label: 'All' },
          ]}
          value={status}
          onChange={setStatus}
        />
        <Input placeholder="Search ref, buyer PO, commodity, country…" className="max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Card className="mt-4" bodyClass="p-0 overflow-x-auto">
        <ErrorBox error={error} />
        {loading && !data ? (
          <Spinner />
        ) : data?.length ? (
          <table className="table-base">
            <thead>
              <tr>
                <th>Shipment</th>
                <th>Route</th>
                <th>Progress</th>
                <th>Ready date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.map((s) => {
                const pct = s.milestones_total ? Math.round(((s.milestones_done ?? 0) / s.milestones_total) * 100) : 0;
                return (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td>
                      <Link to={`/shipments/${s.id}`} className="flex items-start gap-2">
                        <ModeIcon mode={s.mode} className="mt-0.5 size-4 text-slate-400" />
                        <div>
                          <div className="font-medium text-slate-900 hover:text-brand-700">{s.title}</div>
                          <div className="text-xs text-slate-400">
                            {s.ref}
                            {s.external_ref && ` · ${s.external_ref}`}
                            {!isExporter && ` · ${s.exporter_name}`} · updated {timeAgo(s.updated_at)}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="text-xs text-slate-600">
                      {s.origin_city ?? '—'} ({portLabel(s.origin_port)}) → {s.destination_country ?? '—'}
                    </td>
                    <td className="w-48">
                      <div className="mb-1 flex justify-between text-xs text-slate-500">
                        <span className="truncate">{s.next_milestone ?? 'Complete'}</span>
                        <span>{pct}%</span>
                      </div>
                      <Progress value={pct} tone={s.delayed_count ? 'rose' : 'brand'} />
                    </td>
                    <td className="text-xs whitespace-nowrap">{fmtDate(s.ready_date)}</td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={s.status} />
                        {!!s.delayed_count && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-rose-600">
                            <AlertOctagon className="size-3" /> {s.delayed_count} delayed
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <Empty title="No shipments" body={isExporter ? 'Create one manually, import from your ERP (Integrations → Imports), or award a service request.' : undefined} />
        )}
      </Card>
    </>
  );
}
