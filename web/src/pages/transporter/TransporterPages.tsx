import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, Truck } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { Button, CargoSyncMark, Notice, Spinner } from '@/components/ui';
import { TransportWorkspace, type TransportDetail } from '@/components/transport';

type Workspace = TransportDetail & { me: { name: string; businessName: string } };
const KEY = ['transport-workspace'];

/**
 * The transporter's job workspace: one assignment, opened through the exporter's link and an emailed code.
 * No account, no navigation to other shipments – the session cookie is bound to this assignment on the server.
 */
export function TransporterWorkspacePage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<Workspace>('/transport/workspace', { anonymous: true }),
    refetchInterval: (query) => (query.state.error ? false : LIVE_MS),
    retry: false,
  });
  const logout = useMutation({
    mutationFn: () => api('/transport/logout', { method: 'POST', anonymous: true }),
    onSettled: () => {
      qc.removeQueries({ queryKey: KEY });
      nav('/transport-invite', { replace: true });
    },
  });
  if (q.isLoading) return <Spinner label="Opening workspace…" />;
  if (q.isError) {
    const denied = q.error instanceof ApiError && (q.error.status === 401 || q.error.status === 403);
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <Notice tone={denied ? 'warning' : 'danger'} title={denied ? 'You are not signed in to a transport assignment' : 'The workspace could not be loaded'}>
          {denied ? 'Your access may have ended, been withdrawn by the exporter, or your session expired. Open the link the exporter sent you again. If it no longer works, contact the exporter.' : errorMessage(q.error)}
          {!denied && <Button size="sm" variant="secondary" className="mt-2" onClick={() => void q.refetch()}>Try again</Button>}
        </Notice>
      </div>
    );
  }
  const d = q.data!;
  return (
    <div className="min-h-full bg-[#f4f1e9]">
      <header className="sticky top-0 z-30 border-b border-[#12314f]/15 bg-[#0a1e32] text-[#fbf9f3]">
        <div className="mx-auto flex h-15 max-w-3xl items-center gap-3 px-4">
          <CargoSyncMark size="sm" dark />
          <div className="min-w-0 flex-1 border-l border-[#f4f1e9]/15 pl-3 leading-tight">
            <p className="flex items-center gap-1.5 truncate font-mono text-sm font-semibold text-[#fbf9f3]"><Truck className="size-4 text-[#b58c46]" /> {d.shipment.ref}</p>
            <p className="truncate text-xs text-[#f4f1e9]/60">{d.me.name}, {d.me.businessName} · for {d.exporterName}</p>
          </div>
          <Button size="sm" variant="ghostOnDark" onClick={() => logout.mutate()} loading={logout.isPending} aria-label="Sign out"><LogOut className="size-4" /></Button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-3 py-4">
        <TransportWorkspace viewer="transporter" d={d} queryKey={KEY} />
        <p className="mt-6 text-xs text-slate-500">
          Your updates are recorded as reported by you. This platform does not track vehicles by GPS, issue E-Way Bills or Lorry Receipts, or verify vehicle or driver documents.
        </p>
      </main>
    </div>
  );
}
