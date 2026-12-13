import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FORWARDER_ASSIGNMENT_STATUSES, FORWARDER_ROLES, FORWARDER_SCOPES, forwarderMilestoneLabel, forwarderRoleLabel, forwarderScopeLabel } from '@softlink/shared';
import { api, errorMessage } from '@/lib/api';
import { fmtBytes, fmtDateTime } from '@/lib/format';
import { LIVE_MS } from '@/lib/hooks';
import { Badge, Button, Card, Field, Input, Modal, Notice, Select, Textarea, useToast } from '@/components/ui';
import { BookingSummary, type Booking, type FDoc, type FMessage, type FMilestone } from '../forwarder/ForwarderPages';

interface Data {
  active: {
    assignment: { id: string; status: string; companyName: string; contactName: string; email: string; mobile: string | null; role: string; scope: string[]; carrierName: string | null; bookingInstructions: string | null; responseNote: string | null; respondedAt: string | null; closedReason: string | null };
    shipment: { mode: string | null };
    invitation: { id: string; email: string; expiresAt: string; delivery: string; state: string | null } | null;
    booking: Booking | null;
    bookingHistory: Booking[];
    milestones: FMilestone[];
    messages: FMessage[];
    documents: FDoc[];
  } | null;
  history: { id: string; companyName: string; role: string; status: string; responseNote: string | null; closedReason: string | null; updatedAt: string }[];
  inviteDeliveryAvailable: boolean;
}

const INV_STATE: Record<string, string> = {
  email_sent: 'Emailed – not opened yet',
  dev_outbox: 'Link generated (development outbox)',
  shared_manually: 'Link shared manually',
  link_copied: 'Link generated – share it yourself',
  opened: 'Opened by partner',
  redeemed: 'Email verified',
  accepted: 'Accepted',
  completed: 'Completed',
  rejected: 'Rejected',
  expired: 'Link expired',
  revoked: 'Link revoked',
  email_failed: 'Email delivery failed',
};

export function ForwarderSection({ shipmentId, active }: { shipmentId: string; active: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['forwarder-cr', shipmentId], queryFn: () => api<Data>(`/cr/shipments/${shipmentId}/forwarder`), refetchInterval: LIVE_MS });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState('');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['forwarder-cr', shipmentId] });
    void qc.invalidateQueries({ queryKey: ['shipment', shipmentId] });
  };
  const reissue = useMutation({
    mutationFn: (aid: string) => api<{ inviteLink: string }>(`/cr/forwarder/${aid}/reissue`, { method: 'POST' }),
    onSuccess: (r) => {
      setLink(r.inviteLink);
      toast.success('New link issued – earlier links no longer work');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const copied = useMutation({ mutationFn: (aid: string) => api(`/cr/forwarder/${aid}/link-copied`, { method: 'POST' }), onSuccess: refresh });
  const withdraw = useMutation({
    mutationFn: (aid: string) => api(`/cr/forwarder/${aid}/withdraw`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setWithdrawOpen(false);
      setReason('');
      setLink(null);
      toast.success('Access withdrawn');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const send = useMutation({
    mutationFn: (aid: string) => api(`/cr/forwarder/${aid}/messages`, { method: 'POST', body: { body: msg, kind: 'message' } }),
    onSuccess: () => {
      setMsg('');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const openDoc = async (id: string) => {
    const r = await api<{ url: string }>(`/cr/documents/${id}/link?mode=inline`);
    window.open(r.url, '_blank', 'noopener');
  };
  const copy = async (aid: string, l: string) => {
    await navigator.clipboard.writeText(l);
    copied.mutate(aid);
    toast.success('Link copied');
  };

  const d = q.data;
  const cur = d?.active;
  const a = cur?.assignment;
  const canInvite = active && (!a || ['rejected', 'withdrawn'].includes(a.status));
  const live = a && ['invited', 'awaiting_response', 'accepted'].includes(a.status);
  const delays = cur?.milestones.filter((m) => m.type === 'delay_reported') ?? [];

  return (
    <Card
      id="forwarder"
      title="Freight forwarder / carrier"
      actions={canInvite ? <Button onClick={() => setInviteOpen(true)} disabled={!d?.inviteDeliveryAvailable}>Invite forwarder / carrier</Button> : null}
    >
      {q.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {q.isError && <Notice tone="danger">{errorMessage(q.error)}</Notice>}
      {!active && <p className="text-sm text-slate-600">Create the shipment first to invite a forwarder or carrier.</p>}
      {active && d && !d.inviteDeliveryAvailable && <Notice tone="warning">Email delivery is not configured, so the partner cannot receive the one-time code needed to open the link.</Notice>}
      {active && d && !cur && (
        <p className="text-sm text-slate-600">
          No forwarder or carrier yet. Invite the company handling your booking: they record the booking reference, vessel/voyage or flight, ETD/ETA, departure and arrival, and upload HBL/MBL or HAWB/MAWB – through a shipment-specific link, without an account.
        </p>
      )}

      {cur && a && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{a.companyName}</span>
                <Badge tone={a.status === 'accepted' || a.status === 'completed' ? 'success' : a.status === 'rejected' ? 'danger' : 'info'}>{(FORWARDER_ASSIGNMENT_STATUSES as Record<string, string>)[a.status] ?? a.status}</Badge>
                {cur.invitation?.state && !['accepted', 'completed'].includes(cur.invitation.state) && <Badge>{INV_STATE[cur.invitation.state] ?? cur.invitation.state}</Badge>}
              </div>
              <p className="mt-1 text-xs text-slate-600">
                {forwarderRoleLabel(a.role)} · {a.scope.map(forwarderScopeLabel).join(', ')}
                {a.carrierName ? ` · Carrier: ${a.carrierName}` : ''}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">{a.contactName} · {a.email}{a.mobile ? ` · ${a.mobile}` : ''}</p>
              {a.responseNote && <p className="mt-1 text-xs text-slate-700">Partner note: {a.responseNote}</p>}
            </div>
            {live && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" loading={reissue.isPending} onClick={() => reissue.mutate(a.id)}>New link</Button>
                <Button size="sm" variant="ghost" onClick={() => setWithdrawOpen(true)}>Withdraw</Button>
              </div>
            )}
          </div>

          {link && (
            <Notice tone="info" title="Shipment-specific link">
              <p className="mb-2 text-xs">Only {a.email} can open it, with a one-time code sent to that address. Send it by email or WhatsApp.</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 truncate rounded bg-white px-2 py-1 text-xs">{link}</code>
                <Button size="sm" onClick={() => void copy(a.id, link)}>Copy link</Button>
              </div>
            </Notice>
          )}

          {delays.length > 0 && <Notice tone="warning" title="Delay reported by forwarder / carrier">{delays[0]!.remarks ?? 'See the updates below.'}</Notice>}

          <div>
            <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Booking</p>
            {cur.booking ? (
              <div className="rounded-md border border-slate-200 p-3">
                <BookingSummary b={cur.booking} mode={cur.shipment.mode} />
                <p className="mt-2 text-xs text-slate-500">Version {cur.booking.version} · {fmtDateTime(cur.booking.createdAt)} · Forwarder / carrier reported{cur.booking.changeReason ? ` · Changed: ${cur.booking.changeReason}` : ''}</p>
                {cur.bookingHistory.length > 0 && (
                  <details className="mt-2 text-xs text-slate-600">
                    <summary className="cursor-pointer">Earlier versions ({cur.bookingHistory.length})</summary>
                    <ul className="mt-1 space-y-1">
                      {cur.bookingHistory.map((h) => <li key={h.id}>v{h.version}: {h.bookingRef} · ETD {h.etd ?? '—'} · ETA {h.eta ?? '—'}</li>)}
                    </ul>
                  </details>
                )}
              </div>
            ) : (
              <p className="text-sm text-slate-600">{a.status === 'accepted' ? 'Accepted – waiting for the booking to be recorded.' : 'No booking yet.'}</p>
            )}
          </div>

          {cur.milestones.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Updates ({cur.milestones.length})</p>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {cur.milestones.map((m) => (
                  <li key={m.id} className="px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">{forwarderMilestoneLabel(m.type)}{m.location ? ` – ${m.location}` : ''}</span>
                      <Badge tone={m.type === 'delay_reported' ? 'warning' : m.documentId ? 'success' : 'neutral'}>{m.documentId ? 'Evidence attached' : 'Forwarder reported'}</Badge>
                    </div>
                    <p className="text-xs text-slate-500">Happened {fmtDateTime(m.occurredAt)} · entered {fmtDateTime(m.recordedAt)}</p>
                    {m.remarks && <p className="mt-0.5 text-xs text-slate-700">{m.remarks}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {cur.documents.filter((x) => x.uploaderType === 'forwarder').length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Documents from the forwarder / carrier</p>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {cur.documents.filter((x) => x.uploaderType === 'forwarder').map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span><b className="text-slate-900">{x.title}</b> <span className="text-slate-500">{x.typeLabel} · v{x.version} · {fmtBytes(x.sizeBytes)}{x.status === 'superseded' ? ' · superseded' : ''}</span></span>
                    <Button size="sm" variant="ghost" onClick={() => void openDoc(x.id)}>View</Button>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-slate-500">To pass one to your Customs Broker, use &ldquo;Share with broker&rdquo; in the Documents list.</p>
            </div>
          )}

          {(cur.messages.length > 0 || live) && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Messages</p>
              <ul className="mb-2 space-y-1.5">
                {[...cur.messages].reverse().map((m) => (
                  <li key={m.id} className={`rounded-md p-2 text-xs ${m.authorType === 'exporter' ? 'ml-6 bg-sky-50' : 'mr-6 bg-slate-100'}`}>
                    <p className="text-slate-500">{m.authorName} · {fmtDateTime(m.createdAt)}{m.kind === 'clarification' ? ' · needs your answer' : ''}</p>
                    <p className="whitespace-pre-wrap text-slate-800">{m.body}</p>
                  </li>
                ))}
              </ul>
              {live && (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (msg.trim()) send.mutate(a.id); }}>
                  <Input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Message the forwarder / carrier…" className="flex-1" aria-label="Message" />
                  <Button type="submit" variant="secondary" loading={send.isPending}>Send</Button>
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {d && d.history.length > 0 && (
        <details className="mt-4 text-xs text-slate-600">
          <summary className="cursor-pointer">Earlier forwarder / carrier assignments ({d.history.length})</summary>
          <ul className="mt-2 space-y-1">
            {d.history.map((h) => <li key={h.id}>{h.companyName} ({forwarderRoleLabel(h.role)}) – {h.status}{h.responseNote ? `: ${h.responseNote}` : ''}{h.closedReason ? `: ${h.closedReason}` : ''}</li>)}
          </ul>
        </details>
      )}

      {inviteOpen && <InviteModal shipmentId={shipmentId} onClose={() => setInviteOpen(false)} onDone={(l) => { setInviteOpen(false); setLink(l); refresh(); }} />}
      {withdrawOpen && a && (
        <Modal open title="Withdraw forwarder / carrier access" onClose={() => setWithdrawOpen(false)}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">All links and sessions for {a.companyName} stop working immediately. Their earlier updates stay in the timeline.</p>
            <Field label="Reason" required>{(id) => <Textarea id={id} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setWithdrawOpen(false)}>Cancel</Button>
              <Button variant="danger" disabled={reason.trim().length < 3} loading={withdraw.isPending} onClick={() => withdraw.mutate(a.id)}>Withdraw access</Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function InviteModal({ shipmentId, onClose, onDone }: { shipmentId: string; onClose: () => void; onDone: (link: string) => void }) {
  const [f, setF] = useState({ companyName: '', contactName: '', email: '', mobile: '', role: 'forwarder', carrierName: '', bookingInstructions: '' });
  const [scope, setScope] = useState<string[]>(['booking', 'documentation']);
  const [deliveryMode, setDeliveryMode] = useState<'email' | 'copy_only'>('email');
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: () => api<{ inviteLink: string }>(`/cr/shipments/${shipmentId}/forwarder`, { method: 'POST', body: { ...f, mobile: f.mobile || null, carrierName: f.carrierName || null, bookingInstructions: f.bookingInstructions || null, scope, deliveryMode } }),
    onSuccess: (r) => onDone(r.inviteLink),
    onError: (e) => setErr(errorMessage(e)),
  });
  return (
    <Modal open title="Invite a freight forwarder or carrier" onClose={onClose} wide>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setErr(null); m.mutate(); }}>
        {err && <Notice tone="danger">{err}</Notice>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Company name" required>{(id) => <Input id={id} value={f.companyName} onChange={set('companyName')} required />}</Field>
          <Field label="They act as" required>
            {(id) => (
              <Select id={id} value={f.role} onChange={set('role')}>
                {FORWARDER_ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Contact person" required>{(id) => <Input id={id} value={f.contactName} onChange={set('contactName')} required />}</Field>
          <Field label="Email" required hint="The one-time code goes here">{(id) => <Input id={id} type="email" value={f.email} onChange={set('email')} required />}</Field>
          <Field label="Mobile">{(id) => <Input id={id} value={f.mobile} onChange={set('mobile')} />}</Field>
          <Field label="Carrier (if known and different)" hint="e.g. the shipping line the forwarder books with">{(id) => <Input id={id} value={f.carrierName} onChange={set('carrierName')} />}</Field>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-slate-800">Responsibilities</legend>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {FORWARDER_SCOPES.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={scope.includes(s.id)} onChange={(e) => setScope((v) => (e.target.checked ? [...v, s.id] : v.filter((x) => x !== s.id)))} /> {s.label}
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Booking & shipping instructions" hint="Equipment, preferred sailing/flight, cut-offs you know of, special handling">{(id) => <Textarea id={id} value={f.bookingInstructions} onChange={set('bookingInstructions')} />}</Field>
        <Field label="How to send the link">
          {(id) => (
            <Select id={id} value={deliveryMode} onChange={(e) => setDeliveryMode(e.target.value as 'email' | 'copy_only')}>
              <option value="email">Email it to the contact</option>
              <option value="copy_only">Just show me the link – I&apos;ll share it</option>
            </Select>
          )}
        </Field>
        <p className="text-xs text-slate-500">After inviting, use &ldquo;Share with forwarder&rdquo; on the documents they need (e.g. invoice, packing list). Nothing is shared automatically.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={m.isPending} disabled={!scope.length}>Create link</Button>
        </div>
      </form>
    </Modal>
  );
}
