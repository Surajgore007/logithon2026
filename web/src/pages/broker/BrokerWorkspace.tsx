import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { CR_FIELD_LABELS, CR_REQUEST_CATEGORIES } from '@softlink/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { fmtDate, fmtDateTime, todayIso } from '@/lib/format';
import type { BrokerTransportSummary, Doc, Milestone, ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, CargoSyncMark, cx, Field, Input, Modal, Notice, Select, Spinner, Textarea, useToast } from '@/components/ui';
import { CustomsProgress, DocumentsPanel, modeLabel, RequestsPanel, ShipmentFacts, Timeline, UploadDialog, useInvalidateDetail } from '@/components/shipment';

type Workspace = ShipmentDetail & { me: { name: string; businessName: string; email: string } };

const TABS = [
  ['shipment', 'Shipment'],
  ['documents', 'Documents'],
  ['requests', 'Requests'],
  ['customs', 'Customs progress'],
  ['activity', 'Activity'],
] as const;
type Tab = (typeof TABS)[number][0];

export function BrokerWorkspace() {
  const [tab, setTab] = useState<Tab>('shipment');
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['broker-workspace'],
    queryFn: () => api<Workspace>('/broker/workspace', { anonymous: true }),
    refetchInterval: (query) => (query.state.error ? false : LIVE_MS),
    retry: false,
  });
  const [editing, setEditing] = useState<Milestone | null>(null);
  const [requesting, setRequesting] = useState(false);
  const logout = useMutation({
    mutationFn: () => api('/broker/logout', { method: 'POST', anonymous: true }),
    onSettled: () => {
      qc.removeQueries({ queryKey: ['broker-workspace'] });
      nav('/invite', { replace: true });
    },
  });

  if (q.isLoading) return <Spinner label="Opening workspace…" />;
  if (q.isError) {
    const denied = q.error instanceof ApiError && (q.error.status === 401 || q.error.status === 403);
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <Notice tone={denied ? 'warning' : 'danger'} title={denied ? 'You are not signed in to a shipment workspace' : 'The workspace could not be loaded'}>
          {denied ? 'Your access may have ended, been revoked by the exporter, or your session expired. Open the invitation link from the exporter’s email again. If it no longer works, contact the exporter.' : errorMessage(q.error)}
          {!denied && (
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => void q.refetch()}>
              Try again
            </Button>
          )}
        </Notice>
      </div>
    );
  }
  const d = q.data!;
  const s = d.shipment;
  const requestButton = (
    <Button size="sm" onClick={() => setRequesting(true)}>
      Request information
    </Button>
  );

  return (
    <div className="min-h-full bg-[#faf9f6] pb-20 md:pb-6">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#0b1324] text-white">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-3">
          <CargoSyncMark size="sm" dark />
          <div className="min-w-0 flex-1 border-l border-slate-700 pl-3">
            <p className="truncate font-mono text-sm font-semibold text-white">
              {s.ref} <span className="font-sans font-normal text-slate-300">· {d.exporterName}</span>
            </p>
            <p className="truncate text-xs text-slate-400">
              Customs Broker workspace · {d.me.name}, {d.me.businessName}
            </p>
          </div>
          <Button size="sm" variant="ghost" className="text-slate-300 hover:bg-white/10 hover:text-white" onClick={() => logout.mutate()} loading={logout.isPending} aria-label="Sign out">
            <LogOut className="size-4" /> <span className="hidden sm:inline">Sign out</span>
          </Button>
        </div>
        <nav className="mx-auto hidden max-w-4xl gap-1 px-4 pb-2.5 md:flex" aria-label="Workspace">
          {TABS.map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={cx('cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium transition', tab === k ? 'bg-teal-600 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white')}>
              {l}
              {k === 'requests' && d.requests.filter((r) => r.status === 'responded').length > 0 && <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[10px] text-white">{d.requests.filter((r) => r.status === 'responded').length}</span>}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-4xl space-y-4 px-4 py-4">
        {tab === 'shipment' && (
          <>
            <Card title="For your attention">
              {d.actions.broker.length === 0 ? (
                <p className="text-sm text-slate-600">Nothing is waiting for you right now.</p>
              ) : (
                <ul className="space-y-1.5">
                  {d.actions.broker.map((a) => (
                    <li key={a.id}>
                      <button type="button" className="text-left text-sm text-amber-900 underline" onClick={() => setTab(a.kind === 'document' ? 'documents' : a.kind === 'request' ? 'requests' : 'shipment')}>
                        {a.text}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {d.actions.exporter.length > 0 && <p className="mt-3 text-xs text-slate-500">Waiting for the exporter: {d.actions.exporter.map((a) => a.text).join('; ')}</p>}
            </Card>
            {d.pendingChanges.length > 0 && <PendingChanges detail={d} />}
            <Card title="Shipment">
              <div className="mb-4 flex flex-wrap gap-2 text-sm text-slate-700">
                <Badge tone="info">{modeLabel(s.mode) || 'Mode not set'}</Badge>
                <span>{[s.originCountry, s.destCountry].filter(Boolean).join(' → ')}</span>
              </div>
              <ShipmentFacts s={s} />
              <p className="mt-4 text-xs text-slate-500">
                Entered by the exporter {d.exporterName}. Created {fmtDate(s.activatedAt ?? s.createdAt)}, last changed {fmtDateTime(s.updatedAt)}.
              </p>
            </Card>
            <Notice tone="info">
              You can ask the exporter for your client authorisation (Customs Brokers Licensing Regulations) with “Request information”, or upload the signed copy as a document. This invitation does not replace it.
            </Notice>
          </>
        )}
        {tab === 'documents' && <DocumentsPanel viewer="broker" detail={d} />}
        {tab === 'requests' && <RequestsPanel viewer="broker" detail={d} actions={requestButton} />}
        {tab === 'customs' && <CustomsProgress viewer="broker" detail={d} onEdit={setEditing} />}
        {tab === 'activity' && d.transport && <BrokerTransportCard t={d.transport} />}
        {tab === 'activity' && <Timeline viewer="broker" detail={d} />}
      </main>

      {/* Mobile tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-slate-200 bg-white md:hidden" aria-label="Workspace">
        {TABS.map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={cx('px-1 py-2.5 text-[11px] leading-tight', tab === k ? 'font-semibold text-slate-900' : 'text-slate-500')} aria-current={tab === k ? 'page' : undefined}>
            {l === 'Customs progress' ? 'Customs' : l}
          </button>
        ))}
      </nav>

      {editing && <MilestoneDialog m={editing} detail={d} onClose={() => setEditing(null)} />}
      {requesting && <RequestDialog detail={d} onClose={() => setRequesting(false)} />}
    </div>
  );
}

function PendingChanges({ detail }: { detail: ShipmentDetail }) {
  const invalidate = useInvalidateDetail('broker', detail.shipment.id);
  const toast = useToast();
  const ack = useMutation({
    mutationFn: (id: string) => api(`/broker/changes/${id}/acknowledge`, { method: 'POST', anonymous: true }),
    onSuccess: () => {
      toast.success('Marked as reviewed');
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : String(v));
  return (
    <Card title="Shipment details changed by the exporter">
      <div className="space-y-3">
        {detail.pendingChanges.map((c) => (
          <div key={c.id} className="rounded-md border border-amber-300 bg-amber-50/50 p-3">
            <p className="text-xs text-slate-600">
              {c.actorName} · {fmtDateTime(c.createdAt)}
            </p>
            <ul className="mt-1 space-y-0.5 text-sm">
              {Object.entries(c.changes).map(([k, [from, to]]) => (
                <li key={k}>
                  {CR_FIELD_LABELS[k] ?? k}: <span className="text-slate-500 line-through">{show(from)}</span> → <b>{show(to)}</b>
                </li>
              ))}
            </ul>
            <Button size="sm" className="mt-2" onClick={() => ack.mutate(c.id)} loading={ack.isPending && ack.variables === c.id}>
              I have reviewed this change
            </Button>
          </div>
        ))}
        <p className="text-xs text-slate-500">If a Shipping Bill is already filed, any amendment must be made through the authorised customs process. Changes here do not alter official records.</p>
      </div>
    </Card>
  );
}

function MilestoneDialog({ m, detail, onClose }: { m: Milestone; detail: ShipmentDetail; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateDetail('broker', detail.shipment.id);
  const [status, setStatus] = useState(m.status);
  const [reference, setReference] = useState(m.reference ?? '');
  const [eventDate, setEventDate] = useState(m.eventDate ?? '');
  const [remarks, setRemarks] = useState('');
  const [evidenceDocId, setEvidenceDocId] = useState(m.evidenceDocId ?? '');
  const [exception, setException] = useState('');
  const [uploading, setUploading] = useState(false);
  const isFiled = m.type === 'sb_filing' && status === 'filed';
  const isLeo = m.type === 'leo' && status === 'issued';
  const needsRef = isFiled;
  const showRef = m.type === 'sb_filing' || m.type === 'leo';
  const showDate = isFiled || isLeo || ['completed', 'required', 'scheduled', 'query_raised', 'not_required'].includes(status);
  const evidenceOptions = detail.documents.filter((d) => d.status !== 'superseded');
  const save = useMutation({
    mutationFn: () =>
      api(`/broker/milestones/${m.type}`, {
        body: { status, reference: reference.trim() || null, eventDate: eventDate || null, remarks: remarks.trim() || null, evidenceDocId: evidenceDocId || null, evidenceException: !evidenceDocId && exception.trim() ? exception.trim() : null, version: m.version },
        anonymous: true,
      }),
    onSuccess: () => {
      toast.success('Customs progress updated');
      invalidate();
      onClose();
    },
  });
  const valid = (!needsRef || (/^[A-Za-z0-9/-]{3,20}$/.test(reference.trim()) && eventDate)) && (!isLeo || (eventDate && (evidenceDocId || exception.trim().length >= 10)));
  return (
    <Modal
      open
      onClose={onClose}
      title={`Update: ${m.label}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!valid || (status === m.status && !remarks.trim() && reference === (m.reference ?? '') && eventDate === (m.eventDate ?? '') && evidenceDocId === (m.evidenceDocId ?? ''))}>
            Save update
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
        <p className="text-xs text-slate-600">{m.help}</p>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-sm font-medium text-slate-700">Status</legend>
          {Object.entries(m.states).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="radio" name="ms-status" checked={status === k} onChange={() => setStatus(k)} /> {l}
            </label>
          ))}
        </fieldset>
        {isFiled && <Notice tone="info">Enter the Shipping Bill number exactly as it was generated when you filed through the authorised customs process. This platform does not file or generate Shipping Bills.</Notice>}
        {isLeo && <Notice tone="warning">Mark LEO as issued only after Customs has actually issued it. Attach the LEO copy, or record why you cannot attach it.</Notice>}
        {showRef && (
          <Field label={m.type === 'sb_filing' ? 'Shipping Bill number' : 'LEO reference / details (if any)'} required={needsRef}>
            {(id) => <Input id={id} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} />}
          </Field>
        )}
        {showDate && (
          <Field label={isFiled ? 'Filing date' : isLeo ? 'LEO issue date' : 'Date'} required={isFiled || isLeo}>
            {(id) => <Input id={id} type="date" value={eventDate} max={todayIso()} onChange={(e) => setEventDate(e.target.value)} />}
          </Field>
        )}
        <Field label={isLeo ? 'LEO document' : 'Supporting document (optional)'} hint="Choose a document already on this shipment, or upload a new one.">
          {(id) => (
            <div className="flex gap-2">
              <Select id={id} value={evidenceDocId} onChange={(e) => setEvidenceDocId(e.target.value)}>
                <option value="">No document</option>
                {evidenceOptions.map((d: Doc) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                    {d.version > 1 ? ` (v${d.version})` : ''} – {d.uploaderType === 'broker' ? 'uploaded by you' : 'exporter'}
                  </option>
                ))}
              </Select>
              <Button variant="secondary" onClick={() => setUploading(true)}>
                Upload
              </Button>
            </div>
          )}
        </Field>
        {isLeo && !evidenceDocId && (
          <Field label="Evidence exception" hint="Required if no LEO document is attached (at least 10 characters). It is shown to the exporter." required>
            {(id) => <Textarea id={id} value={exception} onChange={(e) => setException(e.target.value)} maxLength={1000} />}
          </Field>
        )}
        <Field label="Remarks (optional)">{(id) => <Textarea id={id} value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={2000} />}</Field>
        <p className="text-xs text-slate-500">This update is shown to the exporter as “Broker reported” (or “Document uploaded by broker” when a document is attached), with your name and the time.</p>
      </div>
      {uploading && (
        <UploadDialog
          onClose={() => setUploading(false)}
          viewer="broker"
          shipmentId={detail.shipment.id}
          defaultType={m.type === 'leo' ? 'leo_copy' : m.type === 'sb_filing' ? 'shipping_bill' : m.type === 'examination' ? 'examination_report' : 'other'}
          onUploaded={(doc) => setEvidenceDocId(doc.id)}
        />
      )}
    </Modal>
  );
}

function RequestDialog({ detail, onClose }: { detail: ShipmentDetail; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useInvalidateDetail('broker', detail.shipment.id);
  const [kind, setKind] = useState<'info_request' | 'customs_query'>('info_request');
  const [category, setCategory] = useState<string>('missing_document');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [requiredAction, setRequiredAction] = useState('');
  const [dateReceived, setDateReceived] = useState('');
  const [deadline, setDeadline] = useState('');
  const [attachment, setAttachment] = useState('');
  const [uploading, setUploading] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api('/broker/requests', {
        body: { kind, category: kind === 'customs_query' ? 'customs_query' : category, title: title.trim(), details: details.trim(), requiredAction: requiredAction.trim() || null, dateReceived: dateReceived || null, responseDeadline: deadline || null, attachmentDocId: attachment || null },
        anonymous: true,
      }),
    onSuccess: () => {
      toast.success(kind === 'customs_query' ? 'Customs query recorded. The exporter has been notified.' : 'Request sent. The exporter has been notified.');
      invalidate();
      onClose();
    },
  });
  const brokerDocs = detail.documents.filter((d) => d.uploaderType === 'broker' && d.status !== 'superseded');
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={kind === 'customs_query' ? 'Record a customs query' : 'Request information from the exporter'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={title.trim().length < 3 || details.trim().length < 3}>
            {kind === 'customs_query' ? 'Record query' : 'Send request'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">Type</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={kind === 'info_request'} onChange={() => setKind('info_request')} /> Information or document needed
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" checked={kind === 'customs_query'} onChange={() => setKind('customs_query')} /> Customs query I received
          </label>
        </fieldset>
        {kind === 'customs_query' && <Notice tone="info">Record only a query or requirement that Customs actually raised. Enter a response deadline only if the query states one.</Notice>}
        {kind === 'info_request' && (
          <Field label="What do you need?">
            {(id) => (
              <Select id={id} value={category} onChange={(e) => setCategory(e.target.value)}>
                {CR_REQUEST_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Title" required>{(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={kind === 'customs_query' ? 'e.g. Query on declared value' : 'e.g. Signed packing list'} />}</Field>
        <Field label={kind === 'customs_query' ? 'Query details' : 'Explanation'} required>
          {(id) => <Textarea id={id} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={4000} rows={4} placeholder="Explain clearly what is wrong or missing." />}
        </Field>
        <Field label="Action required from the exporter (optional)">{(id) => <Input id={id} value={requiredAction} onChange={(e) => setRequiredAction(e.target.value)} maxLength={1000} />}</Field>
        {kind === 'customs_query' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Date received (if known)">{(id) => <Input id={id} type="date" max={todayIso()} value={dateReceived} onChange={(e) => setDateReceived(e.target.value)} />}</Field>
            <Field label="Response deadline (only if stated)">{(id) => <Input id={id} type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />}</Field>
          </div>
        )}
        <Field label="Attachment (optional)">
          {(id) => (
            <div className="flex gap-2">
              <Select id={id} value={attachment} onChange={(e) => setAttachment(e.target.value)}>
                <option value="">No attachment</option>
                {brokerDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </Select>
              <Button variant="secondary" onClick={() => setUploading(true)}>
                Upload
              </Button>
            </div>
          )}
        </Field>
      </div>
      {uploading && (
        <UploadDialog onClose={() => setUploading(false)} viewer="broker" shipmentId={detail.shipment.id} defaultType={kind === 'customs_query' ? 'customs_query_document' : 'other'} onUploaded={(doc) => setAttachment(doc.id)} />
      )}
    </Modal>
  );
}

/** Transport progress the exporter chose to share. Read-only; vehicle and driver details are never included. */
function BrokerTransportCard({ t }: { t: BrokerTransportSummary }) {
  const ack: Record<string, string> = { awaiting: 'awaiting acknowledgement', acknowledged: 'acknowledged', disputed: 'disputed', resolved: 'dispute resolved' };
  return (
    <Card title="Road transport (shared by the exporter)">
      <p className="text-sm text-slate-700">{t.transporter} · {t.status} · to {t.deliveryLocation}</p>
      {t.milestones.length === 0 ? <p className="mt-2 text-sm text-slate-500">No transport updates yet.</p> : (
        <ul className="mt-2 space-y-1 text-sm">
          {t.milestones.map((m, i) => <li key={i}>{m.label} · {fmtDateTime(m.occurredAt)}{m.location && ` · ${m.location}`} <span className="text-xs text-slate-500 italic">(transporter reported)</span></li>)}
        </ul>
      )}
      {t.handover && <p className="mt-2 text-sm">Handed over to {t.handover.receiverName}{t.handover.receiverOrg && ` (${t.handover.receiverOrg})`} at {t.handover.location}, {fmtDateTime(t.handover.handedAt)}{t.handover.packages != null && `, ${t.handover.packages} packages`} – {ack[t.handover.ackStatus] ?? t.handover.ackStatus}</p>}
      <p className="mt-2 text-xs text-slate-500">Reported by the transporter; not GPS-tracked or independently verified.</p>
    </Card>
  );
}
