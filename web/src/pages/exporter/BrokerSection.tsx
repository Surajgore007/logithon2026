import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink, Search } from 'lucide-react';
import { REGISTRY_DISCLAIMER } from '@softlink/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { fmtDate, fmtDateTime } from '@/lib/format';
import type { LookupResult, RegistryEventView, RegistryStatus, ShipmentDetail } from '@/lib/types';
import { usePlatformStatus } from '@/lib/hooks';
import { Badge, Button, Card, DL, Field, Input, Modal, Notice, Textarea, useToast } from '@/components/ui';
import { useInvalidateDetail } from '@/components/shipment';

const OUTCOME: Record<string, { label: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }> = {
  matched: { label: 'Registry record matched', tone: 'success' },
  adverse: { label: 'Adverse registry record found', tone: 'danger' },
  no_match: { label: 'No match in imported registry', tone: 'warning' },
  not_populated: { label: 'Registry not populated', tone: 'warning' },
  stale: { label: 'Matched – snapshot may be outdated', tone: 'warning' },
};

export function RegistryEvents({ events, title }: { events: RegistryEventView[]; title: string }) {
  if (!events.length) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-slate-600">{title}</p>
      <ul className="space-y-1.5">
        {events.map((e, i) => (
          <li key={`${e.noticeNo}-${i}`} className="rounded border border-slate-200 px-2 py-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={e.adverse ? 'danger' : e.type === 'show_cause' || e.type === 'adjudication' ? 'warning' : 'neutral'}>{e.label}</Badge>
              <span className="text-slate-600">{e.date ? fmtDate(e.date) : 'date not stated'}</span>
              {e.noticeNo && <span className="text-slate-500">Notice {e.noticeNo}</span>}
              {e.matchedBy === 'name' && <Badge tone="warning">Matched by name only</Badge>}
            </div>
            <p className="mt-1 text-slate-800">{e.subject}</p>
            <p className="mt-0.5 text-slate-500">
              {e.commissionerate}
              {e.snapshotRetrievedAt && <> · snapshot {fmtDate(e.snapshotRetrievedAt)}</>}
              {e.documentUrl && (
                <>
                  {' · '}
                  <a href={e.documentUrl} target="_blank" rel="noreferrer noopener" className="underline">
                    Original notice <ExternalLink className="inline size-3" />
                  </a>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LookupView({ r }: { r: LookupResult }) {
  const o = OUTCOME[r.outcome]!;
  return (
    <div className="space-y-3">
      {r.outcome === 'matched' && (
        <Notice tone="success" title={r.message}>
          {r.brokers?.map((b) => (
            <p key={b.id}>
              {b.name} – licence {b.licence} – {b.commissionerate}
            </p>
          ))}
        </Notice>
      )}
      {r.outcome === 'adverse' && <Notice tone="danger" title={o.label}>{r.message}</Notice>}
      {r.outcome === 'no_match' && <Notice tone="warning" title={o.label}>{r.message} You can still continue after confirming the broker yourself.</Notice>}
      {r.outcome === 'not_populated' && <Notice tone="warning" title={o.label}>{r.message}</Notice>}
      {r.staleMessage && <Notice tone="warning">{r.staleMessage}</Notice>}
      {(r.outcome === 'matched' || r.outcome === 'adverse') && <p className="text-xs text-slate-600">{r.disclaimer ?? REGISTRY_DISCLAIMER}</p>}
      <RegistryEvents events={r.events ?? []} title="Notices that mention this licence number" />
      <RegistryEvents events={r.nameMatchedEvents ?? []} title="Notices that mention a broker with the same name but give no licence number" />
      {r.outcome === 'matched' && (r.events ?? []).length > 0 && (
        <p className="text-xs text-slate-500">A licence number appearing in a notice is not proof that the licence is currently active or valid at a particular customs station. An absence of adverse notices in this snapshot is not proof either.</p>
      )}
    </div>
  );
}

function RegistryStatusLine() {
  const q = useQuery({ queryKey: ['registry-status'], queryFn: () => api<RegistryStatus>('/cr/registry/status'), staleTime: 300_000 });
  if (!q.data) return null;
  const s = q.data;
  if (!s.populated) return <Notice tone="warning">The Customs Broker registry has not been imported on this server yet. Lookups cannot confirm any broker. Confirm the broker with the relevant Customs authority.</Notice>;
  return (
    <p className="text-xs text-slate-500">
      Registry: {s.brokers} licence numbers found in public notices of {[...new Set(s.sources.map((x) => x.commissionerate))].join(', ')} · snapshot {fmtDate(s.latestRetrievedAt)} · latest notice {fmtDate(s.latestNoticeDate)}
      {s.stale && <span className="text-amber-800"> · snapshot may be outdated</span>}
    </p>
  );
}

export function BrokerSection({ detail }: { detail: ShipmentDetail }) {
  const b = detail.broker;
  const active = detail.shipment.status === 'active';
  return (
    <Card id="broker" title="Customs Broker">
      {!active ? (
        <p className="text-sm text-slate-600">Create the shipment first, then assign and invite your Customs Broker.</p>
      ) : b ? (
        <AssignedBroker detail={detail} />
      ) : (
        <AssignForm detail={detail} />
      )}
      {detail.previousBrokers.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <p className="mb-1 text-xs font-semibold text-slate-600">Previous broker access (revoked)</p>
          <ul className="space-y-1 text-xs text-slate-600">
            {detail.previousBrokers.map((p, i) => (
              <li key={i}>
                {p.businessName} ({p.contactName}, licence {p.licence}) – revoked {fmtDateTime(p.revokedAt)}
                {p.reason ? `: ${p.reason}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function AssignForm({ detail }: { detail: ShipmentDetail }) {
  const toast = useToast();
  const invalidate = useInvalidateDetail('exporter', detail.shipment.id);
  const [licence, setLicence] = useState('');
  const [result, setResult] = useState<LookupResult | null>(null);
  const [form, setForm] = useState({ businessName: '', contactName: '', email: '', mobile: '', station: detail.shipment.loadingPort ?? '' });
  const [ack, setAck] = useState(false);
  const lookup = useMutation({
    mutationFn: () => api<LookupResult>(`/cr/registry/lookup?licence=${encodeURIComponent(licence.trim())}`),
    onSuccess: (r) => {
      setResult(r);
      setAck(false);
      if (!form.businessName && r.brokers?.[0]) setForm((f) => ({ ...f, businessName: r.brokers![0]!.name }));
    },
  });
  const assign = useMutation({
    mutationFn: () => api(`/cr/shipments/${detail.shipment.id}/broker`, { body: { ...form, licenceNo: licence.trim(), mobile: form.mobile || null, station: form.station || null, acknowledgeRegistryResult: ack } }),
    onSuccess: () => {
      toast.success('Customs Broker assigned. Now send the invitation.');
      invalidate();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'registry_acknowledgement_needed') {
        const d = e.details as { lookup?: LookupResult } | undefined;
        if (d?.lookup) setResult(d.lookup);
      }
    },
  });
  const needsAck = result && result.outcome !== 'matched';
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Enter your Customs Broker&apos;s licence number to check it against the imported public registry, then add the contact person who will work on this shipment.</p>
      <RegistryStatusLine />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (licence.trim().length >= 2) lookup.mutate();
        }}
      >
        <Field label="Customs Broker licence number" className="min-w-0 flex-1">
          {(id) => <Input id={id} value={licence} onChange={(e) => { setLicence(e.target.value); setResult(null); }} placeholder="e.g. 11/1234 or R-10/2015" maxLength={40} />}
        </Field>
        <Button type="submit" variant="secondary" loading={lookup.isPending} disabled={licence.trim().length < 2}>
          <Search className="size-4" /> Check registry
        </Button>
      </form>
      {lookup.isError && <Notice tone="danger">{errorMessage(lookup.error)}</Notice>}
      {result && <LookupView r={result} />}
      {result && (
        <form
          className="space-y-4 border-t border-slate-100 pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            assign.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Broker business name" required>{(id) => <Input id={id} value={form.businessName} onChange={set('businessName')} required minLength={2} maxLength={200} />}</Field>
            <Field label="Contact person" required hint="The person who will open the workspace.">{(id) => <Input id={id} value={form.contactName} onChange={set('contactName')} required minLength={2} maxLength={120} />}</Field>
            <Field label="Contact email" required hint="The invitation and one-time sign-in codes go to this address.">{(id) => <Input id={id} type="email" value={form.email} onChange={set('email')} required maxLength={200} />}</Field>
            <Field label="Mobile number (optional)">{(id) => <Input id={id} type="tel" value={form.mobile} onChange={set('mobile')} maxLength={20} />}</Field>
            <Field label="Customs station / location" hint="Where the broker will handle this shipment, e.g. JNCH Nhava Sheva.">{(id) => <Input id={id} value={form.station} onChange={set('station')} maxLength={120} />}</Field>
          </div>
          {needsAck && (
            <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
              <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span>
                I have read the registry result above. I confirm that I have checked this broker myself
                {result.outcome === 'adverse' ? ' (including the adverse notice shown) with the relevant Customs authority' : ''} and want to continue. This decision is recorded in the shipment history.
              </span>
            </label>
          )}
          <Notice tone="info">
            Under the Customs Brokers Licensing Regulations, your broker must obtain your authorisation to act for you. This invitation does not replace that authorisation; the broker can request or upload it in the workspace.
          </Notice>
          {assign.isError && <Notice tone="danger">{errorMessage(assign.error)}</Notice>}
          <Button type="submit" loading={assign.isPending} disabled={!!needsAck && !ack}>
            Assign Customs Broker
          </Button>
        </form>
      )}
    </div>
  );
}

const INVITE_STATE: Record<string, [string, 'success' | 'info' | 'warning' | 'danger' | 'neutral']> = {
  not_sent: ['Invitation not sent', 'neutral'],
  sent: ['Invitation sent – not yet opened', 'info'],
  accepted: ['Invitation accepted', 'success'],
  expired: ['Invitation expired', 'warning'],
  revoked: ['Invitation revoked', 'danger'],
};

function AssignedBroker({ detail }: { detail: ShipmentDetail }) {
  const b = detail.broker!;
  const toast = useToast();
  const invalidate = useInvalidateDetail('exporter', detail.shipment.id);
  const status = usePlatformStatus().data;
  const [issued, setIssued] = useState<{ link: string; expiresAt: string; delivery: string; sentTo: string } | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [reason, setReason] = useState('');
  const [showRegistry, setShowRegistry] = useState(false);
  const invite = useMutation({
    mutationFn: () => api<{ link: string; expiresAt: string; delivery: string; sentTo: string }>(`/cr/broker-assignments/${b.id}/invitations`, { method: 'POST' }),
    onSuccess: (r) => {
      setIssued(r);
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const revoke = useMutation({
    mutationFn: () => api(`/cr/broker-assignments/${b.id}/revoke`, { body: { reason: reason.trim() } }),
    onSuccess: () => {
      toast.success('Broker access revoked. Their earlier updates stay in the history.');
      setRevoking(false);
      setIssued(null);
      invalidate();
    },
  });
  const inv = b.invitation;
  const st = INVITE_STATE[inv?.state ?? 'not_sent']!;
  const outcome = OUTCOME[b.registryOutcome ?? 'no_match'];
  const deliveryText =
    issued?.delivery === 'email_sent' ? `Invitation emailed to ${issued.sentTo}.` : issued?.delivery === 'dev_outbox' ? `Email is not configured on this development server – the message to ${issued.sentTo} was placed in the development outbox and NOT sent.` : issued?.delivery === 'email_failed' ? 'The email could not be sent. Share the link below with the broker yourself.' : '';
  return (
    <div className="space-y-4">
      <DL
        items={[
          ['Business name', b.businessName],
          ['Licence number', b.licence],
          ['Contact person', b.contactName],
          ['Email', b.email],
          ['Mobile', b.mobile],
          ['Customs station', b.station],
          ['Registry check', outcome ? <Badge tone={outcome.tone}>{outcome.label}</Badge> : b.registryOutcome],
          ['Assigned', fmtDateTime(b.assignedAt)],
        ]}
      />
      {b.registrySnapshot && (
        <div>
          <button type="button" className="text-xs text-slate-600 underline" onClick={() => setShowRegistry(!showRegistry)}>
            {showRegistry ? 'Hide' : 'Show'} registry result recorded on {fmtDateTime(b.registrySnapshot.checkedAt)}
          </button>
          {showRegistry && (
            <div className="mt-2 space-y-2">
              <p className="text-xs text-slate-700">{b.registrySnapshot.message}</p>
              <p className="text-xs text-slate-500">{REGISTRY_DISCLAIMER}</p>
              <RegistryEvents events={b.registrySnapshot.events ?? []} title="Notices that mention this licence number" />
              <RegistryEvents events={b.registrySnapshot.nameMatchedEvents ?? []} title="Notices matched by name only" />
            </div>
          )}
        </div>
      )}
      <div className="rounded-md border border-slate-200 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <Badge tone={st[1]}>{st[0]}</Badge>
            {inv?.sentAt && (
              <p className="mt-1 text-xs text-slate-500">
                Last invitation {fmtDateTime(inv.sentAt)} · valid until {fmtDateTime(inv.expiresAt)}
                {inv.firstAcceptedAt && <> · first accepted {fmtDateTime(inv.firstAcceptedAt)}</>}
                {inv.delivery === 'dev_outbox' && ' · not emailed (development outbox)'}
                {inv.delivery === 'email_failed' && ' · email failed'}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => invite.mutate()} loading={invite.isPending} disabled={status ? !status.inviteDelivery : false}>
              {inv && inv.state !== 'not_sent' ? 'Send a new invitation' : 'Send invitation'}
            </Button>
            <Button size="sm" variant="danger" onClick={() => setRevoking(true)}>
              Revoke access
            </Button>
          </div>
        </div>
        {status && !status.inviteDelivery && (
          <div className="mt-2">
            <Notice tone="warning">Email delivery is not configured on this server, so the broker cannot receive their one-time sign-in code. Invitations are disabled until SMTP is configured.</Notice>
          </div>
        )}
        {inv && inv.state !== 'not_sent' && <p className="mt-2 text-xs text-slate-500">Sending a new invitation makes all earlier links stop working.</p>}
        {issued && (
          <div className="mt-3 space-y-2">
            <Notice tone={issued.delivery === 'email_sent' ? 'success' : 'warning'}>{deliveryText}</Notice>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-2">
              <p className="mb-1 text-xs text-slate-600">Invitation link (shown once). The broker will also need the one-time code sent to {issued.sentTo}, so the link alone does not give access.</p>
              <div className="flex gap-2">
                <Input readOnly value={issued.link} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    navigator.clipboard.writeText(issued.link).then(
                      () => toast.success('Link copied'),
                      () => toast.info('Select the link and copy it manually'),
                    )
                  }
                >
                  <Copy className="size-3.5" /> Copy
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
      <Modal
        open={revoking}
        onClose={() => setRevoking(false)}
        title={`Revoke access for ${b.businessName}?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRevoking(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => revoke.mutate()} loading={revoke.isPending} disabled={reason.trim().length < 3}>
              Revoke access
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <p>The broker&apos;s links and open sessions stop working immediately. Everything they already reported and uploaded stays in the shipment history. You can then assign the same or another broker.</p>
          {revoke.isError && <Notice tone="danger">{errorMessage(revoke.error)}</Notice>}
          <Field label="Reason" required>{(id) => <Textarea id={id} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Changed broker for this shipment" />}</Field>
        </div>
      </Modal>
    </div>
  );
}
