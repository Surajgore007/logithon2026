import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { Button, Card, Empty, PageHeader, Spinner, StatusBadge, Tabs } from '@/components/ui';

interface AdminOrg {
  id: string;
  name: string;
  type: string;
  city: string | null;
  gstin: string | null;
  iec: string | null;
  verification_status: string;
  user_count: number;
  created_at: string;
}

export function AdminPage() {
  const { isAdmin } = useAuth();
  const [status, setStatus] = useState('pending');
  const { data, loading, reload } = useApi<AdminOrg[]>(isAdmin ? `/admin/orgs${status ? `?status=${status}` : ''}` : null);
  if (!isAdmin) return <Navigate to="/" replace />;
  const setVerification = async (id: string, s: string) => {
    await api(`/admin/orgs/${id}/verification`, { body: { status: s } });
    reload();
  };
  return (
    <>
      <PageHeader title="Platform administration" subtitle="Verify organisations before they get the trust badge in the directory" />
      <Tabs tabs={[{ id: 'pending', label: 'Pending review' }, { id: 'verified', label: 'Verified' }, { id: 'unverified', label: 'Unverified' }, { id: '', label: 'All' }]} value={status} onChange={setStatus} />
      <Card className="mt-4" bodyClass="p-0 overflow-x-auto">
        {loading && !data ? (
          <Spinner />
        ) : data?.length ? (
          <table className="table-base">
            <thead><tr><th>Organisation</th><th>Type</th><th>GSTIN / IEC</th><th>Users</th><th>Joined</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {data.map((o) => (
                <tr key={o.id}>
                  <td className="font-medium">{o.name}<div className="text-xs font-normal text-slate-400">{o.city}</div></td>
                  <td className="text-xs">{o.type}</td>
                  <td className="text-xs">{o.gstin ?? '—'}<br />{o.iec ?? ''}</td>
                  <td>{o.user_count}</td>
                  <td className="text-xs">{fmtDate(o.created_at)}</td>
                  <td><StatusBadge status={o.verification_status} /></td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {o.verification_status !== 'verified' && <Button size="sm" variant="success" onClick={() => setVerification(o.id, 'verified')}>Verify</Button>}
                      {o.verification_status === 'pending' && <Button size="sm" variant="ghost" onClick={() => setVerification(o.id, 'rejected')}>Reject</Button>}
                      {o.verification_status === 'verified' && <Button size="sm" variant="ghost" onClick={() => setVerification(o.id, 'unverified')}>Revoke</Button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="Nothing to review" />
        )}
      </Card>
    </>
  );
}
