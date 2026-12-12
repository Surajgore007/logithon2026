import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Truck } from 'lucide-react';
import { api } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { Badge, Button, Card, ErrorState, Field, Input, Modal, Notice, Spinner, Textarea, useToast } from '@/components/ui';
import { assignmentTone, TransportWorkspace, type TransportDetail } from '@/components/transport';

interface Data {
  current: TransportDetail | null;
  history: { id: string; businessName: string; contactName: string; status: string; statusLabel: string; reason: string | null; createdAt: string; updatedAt: string }[];
}
interface InviteResult { assignmentId: string; link: string; delivery: string; sentTo: string; expiresAt: string }
const DELIVERY: Record<string, string> = { email_sent: 'Emailed', dev_outbox: 'Link generated (email not configured – kept in the development outbox)', link_copied: 'Link generated · shared manually', email_failed: 'Link generated · email failed', pending: 'Link generated' };

/** Exporter side of road transport: invite, follow progress, acknowledge or dispute, withdraw. */
export function TransportSection({ shipmentId, active, dispatchPlace }: { shipmentId: string; active: boolean; dispatchPlace: string | null }) {
  const key = ['shipment-transport', shipmentId];
  const qc = useQueryClient();
  const toast = useToast();
  const [invite, setInvite] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const [sent, setSent] = useState<InviteResult | null>(null);
  const q = useQuery({ queryKey: key, queryFn: () => api<Data>(`/cr/shipments/${shipmentId}/transport`), refetchInterval: LIVE_MS, enabled: active });
  const done = (r?: unknown) => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['shipment', shipmentId] });
    if (r && typeof r === 'object' && 'link' in r) setSent(r as InviteResult);
  };
  const m = useMutation({
    mutationFn: (v: { path: string; body?: unknown; method?: string }) => api(v.path, { body: v.body, method: v.method as never }),
    onSuccess: (r) => done(r),
    onError: (e) => toast.error(e),
  });

  if (!active)
    return (
      <Card id="transport" title={<span className="flex items-center gap-2"><Truck className="size-4" /> Transportation / Road logistics</span>}>
        <p className="text-sm text-slate-600">Create the shipment first; then you can invite a road transporter.</p>
      </Card>
    );
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const { current, history } = q.data!;
  const a = current?.assignment;
  return (
    <section id="transport" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><Truck className="size-4" /> Transportation / Road logistics</h2>
        <div className="flex flex-wrap gap-2">
          {current?.can.reissue && <Button size="sm" variant="secondary" loading={m.isPending} onClick={() => m.mutate({ path: `/cr/transport/${a!.id}/reissue`, method: 'POST' })}>Regenerate link</Button>}
          {current?.can.withdraw && <Button size="sm" variant="ghost" onClick={() => setWithdraw(true)}>{a!.status === 'accepted' ? 'Cancel assignment' : 'Revoke link & withdraw'}</Button>}
          {(!current || a!.status === 'completed') && !(current && a!.status !== 'completed') && <Button size="sm" onClick={() => setInvite(true)}>Invite transporter</Button>}
        </div>
      </div>

      {sent && (
        <Notice tone={sent.delivery === 'email_failed' ? 'warning' : 'success'} title="Invitation created">
          {sent.delivery === 'email_sent' && <>Emailed to {sent.sentTo}. </>}
          {sent.delivery === 'dev_outbox' && <>Email is not configured on this server, so nothing was sent – the message is in the development outbox. </>}
          {sent.delivery === 'email_failed' && <>The email could not be sent. </>}
          Share this link with the transporter (valid until {fmtDate(sent.expiresAt)}). It is shown only now – to get it again, regenerate it. When they open it they confirm a one-time code emailed to {sent.sentTo}; no account is needed:
          <div className="mt-2 flex gap-2">
            <Input readOnly value={sent.link} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} />
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(sent.link).then(() => {
                  toast.success('Link copied – share it on WhatsApp or email');
                  m.mutate({ path: `/cr/transport/${sent.assignmentId}/link-copied`, method: 'POST' });
                }, () => toast.error(new Error('Copy failed – select the link and copy it manually')))
              }
            >
              Copy link
            </Button>
          </div>
        </Notice>
      )}

      {!current ? (
        <Card>
          <p className="text-sm text-slate-600">No transporter yet. Invite the road transporter who will collect the cargo{dispatchPlace ? ` from ${dispatchPlace}` : ''} and take it to the port, CFS, ICD or other handover point. They only see the pickup, delivery and cargo details – not your invoice values or customs documents unless you share a document with them.</p>
        </Card>
      ) : (
        <>
          {['invited', 'awaiting_response'].includes(a!.status) && current.invitation && (
            <Notice tone="info">
              {DELIVERY[current.invitation.delivery] ?? current.invitation.delivery} · {fmtDateTime(current.invitation.sentAt)} for {a!.email} · expires {fmtDate(current.invitation.expiresAt)}
              {current.invitation.firstOpenedAt ? ` · opened ${fmtDateTime(current.invitation.firstOpenedAt)}` : ' · not opened yet'}. The transporter is not assigned until they accept.
            </Notice>
          )}
          {a!.status === 'expired' && <Notice tone="warning">The invitation expired before the transporter opened it. Withdraw it and invite again.</Notice>}
          {['accepted', 'completed'].includes(a!.status) && (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={!!a!.shareWithBroker} onChange={(e) => m.mutate({ path: `/cr/transport/${a!.id}`, method: 'PATCH', body: { shareWithBroker: e.target.checked } })} />
              Share transport progress (pickup, arrival, handover – not vehicle or driver details) with the Customs Broker
            </label>
          )}
          <TransportWorkspace viewer="exporter" d={current} queryKey={key} />
        </>
      )}

      {history.length > 0 && (
        <details className="rounded border border-slate-200 bg-white p-3 text-sm">
          <summary className="cursor-pointer text-slate-700">Earlier transport assignments ({history.length})</summary>
          <ul className="mt-2 space-y-1">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-2">
                <b>{h.businessName}</b> ({h.contactName}) <Badge tone={assignmentTone(h.status)}>{h.statusLabel}</Badge>
                <span className="text-xs text-slate-500">{fmtDateTime(h.updatedAt)}{h.reason && ` – “${h.reason}”`}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Modal
        open={invite}
        onClose={() => setInvite(false)}
        title="Invite a road transporter (no account needed)"
        wide
        footer={<><Button variant="secondary" onClick={() => setInvite(false)}>Cancel</Button><Button type="submit" form="f-tinv" loading={m.isPending}>Generate link</Button></>}
      >
        <form
          id="f-tinv"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            m.mutate({ path: `/cr/shipments/${shipmentId}/transport`, body: Object.fromEntries(new FormData(e.currentTarget)) }, { onSuccess: () => setInvite(false) });
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Transporter business name" required>{(id) => <Input id={id} name="businessName" required minLength={2} />}</Field>
            <Field label="Contact person" required>{(id) => <Input id={id} name="contactName" required minLength={2} />}</Field>
            <Field label="Email" required hint="A one-time code goes to this address when they open the link.">{(id) => <Input id={id} name="email" type="email" required />}</Field>
            <Field label="Mobile">{(id) => <Input id={id} name="mobile" type="tel" />}</Field>
          </div>
          <Field label="Pickup address" required>{(id) => <Textarea id={id} name="pickupAddress" required minLength={5} defaultValue={dispatchPlace ?? ''} />}</Field>
          <Field label="Delivery / handover location" required hint="e.g. the CFS, ICD, port terminal or warehouse">{(id) => <Textarea id={id} name="deliveryLocation" required minLength={3} />}</Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Pickup date">{(id) => <Input id={id} name="pickupDate" type="date" />}</Field>
            <Field label="Pickup window">{(id) => <Input id={id} name="pickupWindow" placeholder="e.g. 10:00–13:00" />}</Field>
            <Field label="Expected delivery">{(id) => <Input id={id} name="expectedDeliveryDate" type="date" />}</Field>
          </div>
          <Field label="Cargo handling instructions">{(id) => <Textarea id={id} name="handlingInstructions" />}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Vehicle requirements">{(id) => <Input id={id} name="vehicleRequirements" placeholder="e.g. 20 ft container, closed body" />}</Field>
            <Field label="Respond by">{(id) => <Input id={id} name="responseDeadline" type="date" />}</Field>
          </div>
          <Field label="Special instructions">{(id) => <Textarea id={id} name="specialInstructions" />}</Field>
          <p className="text-xs text-slate-500">The transporter sees the pickup, delivery and cargo description, package count and weight. Invoice values and customs documents are not shared unless you choose to share a document with them.</p>
        </form>
      </Modal>

      <Modal
        open={withdraw}
        onClose={() => setWithdraw(false)}
        title={a?.status === 'accepted' ? 'Cancel transport assignment' : 'Withdraw invitation'}
        footer={<><Button variant="secondary" onClick={() => setWithdraw(false)}>Back</Button><Button type="submit" form="f-tw" variant="danger" loading={m.isPending}>Confirm</Button></>}
      >
        <form id="f-tw" onSubmit={(e) => { e.preventDefault(); m.mutate({ path: `/cr/transport/${a!.id}/withdraw`, body: { reason: new FormData(e.currentTarget).get('reason') } }, { onSuccess: () => setWithdraw(false) }); }}>
          <Field label="Reason" required>{(id) => <Textarea id={id} name="reason" required minLength={3} />}</Field>
          <p className="mt-2 text-xs text-slate-500">The transporter loses access to new updates. Everything recorded so far stays in the history.</p>
        </form>
      </Modal>
    </section>
  );
}
