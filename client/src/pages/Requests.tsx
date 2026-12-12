import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { categoryLabel } from '@/lib/meta';
import { fmtDate, fmtMoney, timeAgo } from '@/lib/format';
import type { ServiceRequest } from '@/lib/types';
import { Button, Card, Empty, ErrorBox, PageHeader, Spinner, StatusBadge, Tabs } from '@/components/ui';

export function RequestsPage() {
  const { isProvider, isExporter } = useAuth();
  const [status, setStatus] = useState<'open' | 'awarded' | ''>('open');
  const { data, loading, error } = useApi<ServiceRequest[]>(`/requests${status ? `?status=${status}` : ''}`, { live: (e) => !!e.requestId });

  return (
    <>
      <PageHeader
        title={isProvider ? 'Opportunities' : 'Service requests'}
        subtitle={isProvider ? 'Quote requests you were invited to, plus open requests in your service categories' : 'Request quotes for freight, customs, transport, warehousing and more'}
        actions={isExporter && <Link to="/requests/new"><Button icon={<Plus className="size-4" />}>New request</Button></Link>}
      />
      <Tabs tabs={[{ id: 'open', label: 'Open' }, { id: 'awarded', label: 'Awarded' }, { id: '', label: 'All' }]} value={status} onChange={setStatus} />
      <Card className="mt-4" bodyClass="p-0 overflow-x-auto">
        <ErrorBox error={error} />
        {loading && !data ? (
          <Spinner />
        ) : data?.length ? (
          <table className="table-base">
            <thead>
              <tr>
                <th>Request</th>
                <th>Service</th>
                <th>Route</th>
                <th>Needed by</th>
                <th>{isProvider ? 'Your response' : 'Quotes'}</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td>
                    <Link to={`/requests/${r.id}`} className="font-medium text-slate-900 hover:text-brand-700">{r.title}</Link>
                    <div className="text-xs text-slate-400">{r.ref} · {isProvider ? r.exporter_name : `created ${timeAgo(r.created_at)}`}</div>
                  </td>
                  <td className="whitespace-nowrap">{categoryLabel(r.category)}</td>
                  <td className="text-xs text-slate-600">{r.origin_city ?? '—'} → {r.destination_country ?? '—'}</td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(r.needed_by)}</td>
                  <td className="text-xs">
                    {isProvider ? (
                      r.my_quote_id ? (
                        <span>{fmtMoney(r.my_quote_amount, r.my_quote_currency ?? 'INR')} <StatusBadge status={r.my_quote_status ?? 'submitted'} /></span>
                      ) : (
                        <span className="flex items-center gap-1">
                          <StatusBadge status={r.invite_status ?? 'open'} label={r.invite_status ? undefined : 'Open to all'} />
                          {r.match_score ? <span className="text-slate-400">{r.match_score}% fit</span> : null}
                        </span>
                      )
                    ) : (
                      <span>{r.quote_count}/{r.invite_count} {r.best_amount ? `· best ${fmtMoney(r.best_amount)}` : ''}</span>
                    )}
                  </td>
                  <td><StatusBadge status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="No requests here" body={isExporter ? 'Raise a request and Smart Match will suggest the best providers to invite.' : 'Complete your capabilities in Settings so exporters can find you.'} />
        )}
      </Card>
    </>
  );
}
