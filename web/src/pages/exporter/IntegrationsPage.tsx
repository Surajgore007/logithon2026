import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { Badge, Button, Card, CardSkeleton, ErrorState, Field, Input, Notice, PageHeader, Select, useToast } from '@/components/ui';

export interface Provider { id: string; name: string; category: string; status: 'configured' | 'not_configured' | 'not_integrated' | 'requires_registration'; liveTested: boolean; referenceTypes: string[]; description: string; requirements: string; sources: string[] }
export interface Subscription { id: string; shipmentId: string; shipmentRef: string; provider: string; referenceType: string; reference: string; status: string; lastSyncAt: string | null; lastError: string | null; eventCount: number; latestEvent: { description: string; occurredAt: string | null; receivedAt: string } | null }

const STATUS: Record<Provider['status'], { label: string; tone: 'success' | 'neutral' | 'warning' | 'info' }> = {
  configured: { label: 'Configured', tone: 'success' },
  not_configured: { label: 'Not configured', tone: 'neutral' },
  not_integrated: { label: 'Not integrated', tone: 'warning' },
  requires_registration: { label: 'Needs provider registration', tone: 'info' },
};
const REF: Record<string, string> = { booking: 'Booking reference', bill_of_lading: 'Bill of lading no.', container: 'Container no.', awb: 'Air waybill no.' };

function ProviderCard({ p }: { p: Provider }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-slate-900">{p.name}</p>
        <div className="flex gap-1.5">
          <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
          {p.status === 'configured' && !p.liveTested && <Badge tone="warning">Not tested with a live provider</Badge>}
        </div>
      </div>
      <p className="mt-1.5 text-sm text-slate-600">{p.description}</p>
      <p className="mt-1.5 text-xs text-slate-500"><b>What it needs:</b> {p.requirements}</p>
      {p.sources.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
          {p.sources.map((s) => <a key={s} href={s} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[#1f4b8f] underline">{new URL(s).hostname}<ExternalLink className="size-3" aria-hidden /></a>)}
        </p>
      )}
    </div>
  );
}

export function SubscriptionList({ subs, showShipment }: { subs: Subscription[]; showShipment?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const sync = useMutation({
    mutationFn: (id: string) => api<{ created?: number; duplicates?: number; skipped?: boolean; reason?: string }>(`/cr/integrations/${id}/sync`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(r.skipped ? r.reason ?? 'Nothing to pull' : `${r.created ?? 0} new event(s), ${r.duplicates ?? 0} already known`);
      void qc.invalidateQueries();
    },
    onError: (e) => {
      toast.error(e);
      void qc.invalidateQueries();
    },
  });
  const pause = useMutation({ mutationFn: (id: string) => api(`/cr/integrations/${id}/pause`, { method: 'POST' }), onSuccess: () => void qc.invalidateQueries() });
  if (!subs.length) return <p className="text-sm text-slate-600">No references followed yet.</p>;
  return (
    <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
      {subs.map((s) => (
        <li key={s.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-sm">
          <div className="min-w-0">
            <p className="font-medium text-slate-900">
              {showShipment && <Link to={`/shipments/${s.shipmentId}`} className="mr-1 font-mono text-xs underline">{s.shipmentRef}</Link>}
              {REF[s.referenceType] ?? s.referenceType}: {s.reference}
            </p>
            <p className="text-xs text-slate-500">
              {s.provider === 'webhook' ? 'Signed webhook' : 'DCSA Track & Trace'} · {s.eventCount} event(s) · {s.lastSyncAt ? `last activity ${fmtDateTime(s.lastSyncAt)}` : 'no activity yet'}
            </p>
            {s.latestEvent && <p className="text-xs text-slate-600">Latest: {s.latestEvent.description}</p>}
            {s.lastError && <p className="text-xs text-red-700">Last error: {s.lastError}</p>}
            {s.provider === 'webhook' && <p className="text-xs text-slate-500">Subscription id for the sender: <code>{s.id}</code></p>}
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={s.status === 'active' ? 'success' : s.status === 'error' ? 'danger' : 'neutral'}>{s.status}</Badge>
            {s.provider === 'dcsa_tnt' && s.status !== 'paused' && <Button size="sm" variant="secondary" loading={sync.isPending && sync.variables === s.id} onClick={() => sync.mutate(s.id)}>Sync now</Button>}
            {s.status !== 'paused' && <Button size="sm" variant="ghost" onClick={() => pause.mutate(s.id)}>Stop</Button>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ShipmentIntegrations({ shipmentId, active }: { shipmentId: string; active: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['shipment-integrations', shipmentId], queryFn: () => api<{ providers: Provider[]; subscriptions: Subscription[] }>(`/cr/shipments/${shipmentId}/integrations`) });
  const usable = q.data?.providers.filter((p) => p.status === 'configured' && p.referenceTypes.length) ?? [];
  const [provider, setProvider] = useState('');
  const [referenceType, setReferenceType] = useState('booking');
  const [reference, setReference] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => api(`/cr/shipments/${shipmentId}/integrations`, { method: 'POST', body: { provider: provider || usable[0]?.id, referenceType, reference } }),
    onSuccess: () => {
      setReference('');
      setErr(null);
      void qc.invalidateQueries({ queryKey: ['shipment-integrations', shipmentId] });
    },
    onError: (e) => setErr(errorMessage(e)),
  });
  const chosen = usable.find((p) => p.id === (provider || usable[0]?.id));
  return (
    <Card id="integrations" title="External tracking" actions={<Link to="/integrations" className="text-xs text-[#1f4b8f] underline">All integrations</Link>}>
      {q.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {q.data && (
        <div className="space-y-3">
          {usable.length === 0 ? (
            <p className="text-sm text-slate-600">No external tracking provider is configured on this server, so updates come from your partners. <Link to="/integrations" className="underline">See what can be connected</Link>.</p>
          ) : active ? (
            <form className="grid grid-cols-1 items-end gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
              <Field label="Provider">{(id) => <Select id={id} value={provider || usable[0]!.id} onChange={(e) => setProvider(e.target.value)}>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
              <Field label="Reference type">{(id) => <Select id={id} value={referenceType} onChange={(e) => setReferenceType(e.target.value)}>{chosen?.referenceTypes.map((r) => <option key={r} value={r}>{REF[r]}</option>)}</Select>}</Field>
              <Field label="Reference">{(id) => <Input id={id} value={reference} onChange={(e) => setReference(e.target.value)} required minLength={3} />}</Field>
              <Button type="submit" loading={add.isPending}>Follow</Button>
            </form>
          ) : null}
          {err && <Notice tone="danger">{err}</Notice>}
          <SubscriptionList subs={q.data.subscriptions} />
          {q.data.subscriptions.length > 0 && <p className="text-xs text-slate-500">Events from providers appear in the timeline as &ldquo;External provider reported&rdquo;.</p>}
        </div>
      )}
    </Card>
  );
}

export function IntegrationsPage() {
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api<{ providers: Provider[]; subscriptions: Subscription[] }>('/cr/integrations') });
  if (q.isLoading) return <CardSkeleton />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const d = q.data!;
  const groups: [string, string, Provider[]][] = [
    ['Logistics tracking', 'Connect carriers or partner systems to pull or push shipment events.', d.providers.filter((p) => p.category !== 'government')],
    ['Government systems', 'Researched for feasibility. None offers an open API to CargoSync today, so customs progress stays Customs Broker-reported with evidence.', d.providers.filter((p) => p.category === 'government')],
  ];
  return (
    <div className="space-y-5">
      <PageHeader title="Integrations" subtitle="What CargoSync can connect to, and what each connection needs. Nothing is shown as connected unless it really is." />
      {groups.map(([title, sub, list]) => (
        <section key={title} className="space-y-2">
          <h2 className="font-display text-sm font-semibold text-[#0b1324]">{title}</h2>
          <p className="text-xs text-slate-500">{sub}</p>
          <div className="grid gap-3 lg:grid-cols-2">{list.map((p) => <ProviderCard key={p.id} p={p} />)}</div>
        </section>
      ))}
      <Card title="Followed references">
        <SubscriptionList subs={d.subscriptions} showShipment />
      </Card>
      <Card title="Sending events by webhook">
        <div className="space-y-2 text-sm text-slate-700">
          <p>When the signed webhook is configured, a partner system can send events to <code>POST /api/integrations-inbound/webhook</code> with:</p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            <li><code>X-CargoSync-Timestamp</code>: Unix seconds (requests older than 5 minutes are refused)</li>
            <li><code>X-CargoSync-Signature</code>: hex HMAC-SHA256 of <code>timestamp + &quot;.&quot; + raw body</code> using the shared secret</li>
            <li>Body: <code>{'{ "subscriptionId": "…", "events": [{ "id": "…", "type": "…", "description": "…", "location": "…", "occurredAt": "ISO-8601" }] }'}</code></li>
          </ul>
          <p className="text-xs text-slate-500">Events with an id already received are ignored, so retries are safe.</p>
        </div>
      </Card>
    </div>
  );
}
