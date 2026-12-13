import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FORWARDER_ASSIGNMENT_STATUSES, FORWARDER_MILESTONES, forwarderMilestoneLabel, forwarderRoleLabel, forwarderScopeLabel } from '@softlink/shared';
import { api } from '@/lib/api';
import { fmtBytes, fmtDate, fmtDateTime } from '@/lib/format';
import { LIVE_MS } from '@/lib/hooks';
import { HandoverPanel, type HandoverView } from '@/components/custody';
import { modeLabel } from '@/components/shipment';
import { Badge, Button, Card, CargoSyncMark, ErrorState, Field, Input, Notice, Select, Spinner, Textarea, useToast } from '@/components/ui';

export interface Booking {
  id: string;
  version: number;
  bookingRef: string;
  carrierName: string | null;
  vesselName: string | null;
  voyageNo: string | null;
  flightNo: string | null;
  portOfLoading: string | null;
  portOfDischarge: string | null;
  etd: string | null;
  eta: string | null;
  cutoffAt: string | null;
  containerInfo: string | null;
  remarks: string | null;
  changeReason: string | null;
  recordedByName: string;
  createdAt: string;
}
export interface FMilestone { id: string; type: string; occurredAt: string; recordedAt: string; location: string | null; remarks: string | null; documentId: string | null; source: string; recordedByName: string }
export interface FDoc { id: string; docType: string; typeLabel: string; title: string; filename: string; sizeBytes: number; version: number; uploaderType: string; uploaderName: string; createdAt: string; status: string; forwarderAssignmentId: string | null }
export interface FMessage { id: string; kind: string; authorType: string; authorName: string; body: string; createdAt: string }

interface Workspace {
  me: { name: string; businessName: string };
  assignment: { id: string; status: string; companyName: string; role: string; scope: string[]; carrierName: string | null; bookingInstructions: string | null };
  shipment: {
    ref: string; mode: string | null; originCountry: string | null; destCountry: string | null; dispatchPlace: string | null; loadingPort: string | null; destPort: string | null;
    goodsDescription: string | null; hsCode: string | null; packages: number | null; packageType: string | null; grossWeightKg: number | null; volumeCbm: number | null; dimensions: string | null;
    incoterm: string | null; incotermPlace: string | null; cargoReadyDate: string | null; targetShipDate: string | null;
  };
  booking: Booking | null;
  bookingHistory: Booking[];
  milestones: FMilestone[];
  messages: FMessage[];
  documents: FDoc[];
  allowedDocTypes: { id: string; label: string }[];
}

export function BookingSummary({ b, mode }: { b: Booking; mode: string | null }) {
  const rows: [string, string | null][] = [
    ['Booking reference', b.bookingRef],
    ['Carrier', b.carrierName],
    [mode === 'air' ? 'Flight' : 'Vessel / voyage', mode === 'air' ? b.flightNo : [b.vesselName, b.voyageNo].filter(Boolean).join(' / ') || null],
    ['Route', [b.portOfLoading, b.portOfDischarge].filter(Boolean).join(' → ') || null],
    ['ETD', b.etd ? fmtDate(b.etd) : null],
    ['ETA', b.eta ? fmtDate(b.eta) : null],
    ['Cut-off', b.cutoffAt],
    ['Equipment', b.containerInfo],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs text-slate-500">{k}</dt>
          <dd className="font-medium text-slate-900">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function ForwarderWorkspacePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['forwarder-ws'], queryFn: () => api<Workspace>('/forwarder/workspace', { anonymous: true }), refetchInterval: LIVE_MS, retry: false });
  const custodyQ = useQuery({ queryKey: ['forwarder-custody'], queryFn: () => api<HandoverView[]>('/forwarder/custody', { anonymous: true }), enabled: q.isSuccess, refetchInterval: LIVE_MS });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['forwarder-ws'] });

  const [rejectReason, setRejectReason] = useState('');
  const [showReject, setShowReject] = useState(false);
  const [bk, setBk] = useState<Record<string, string>>({});
  const [editingBooking, setEditingBooking] = useState(false);
  const [msType, setMsType] = useState('booking_confirmed');
  const [msTime, setMsTime] = useState(nowLocal);
  const [msLocation, setMsLocation] = useState('');
  const [msRemarks, setMsRemarks] = useState('');
  const [msDocId, setMsDocId] = useState('');
  const [msKey, setMsKey] = useState(() => crypto.randomUUID());
  const [docType, setDocType] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [replaces, setReplaces] = useState('');
  const [msg, setMsg] = useState('');
  const [msgKind, setMsgKind] = useState<'message' | 'clarification'>('message');

  const respond = useMutation({
    mutationFn: (decision: 'accept' | 'reject') => api('/forwarder/respond', { method: 'POST', anonymous: true, body: { decision, reason: decision === 'reject' ? rejectReason : null } }),
    onSuccess: (_r, d) => {
      toast.success(d === 'accept' ? 'Assignment accepted' : 'Assignment rejected – the exporter has been told');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const saveBooking = useMutation({
    mutationFn: () => {
      const body: Record<string, string | null> = {};
      for (const k of ['bookingRef', 'carrierName', 'vesselName', 'voyageNo', 'flightNo', 'portOfLoading', 'portOfDischarge', 'etd', 'eta', 'cutoffAt', 'containerInfo', 'remarks', 'changeReason']) body[k] = bk[k]?.trim() || null;
      return api('/forwarder/booking', { method: 'POST', anonymous: true, body });
    },
    onSuccess: () => {
      toast.success('Booking saved – the exporter can see it now');
      setEditingBooking(false);
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const recordMs = useMutation({
    mutationFn: () =>
      api('/forwarder/milestones', {
        method: 'POST',
        anonymous: true,
        body: { type: msType, occurredAt: new Date(msTime).toISOString(), location: msLocation || null, remarks: msRemarks || null, documentId: msDocId || null, idempotencyKey: msKey },
      }),
    onSuccess: () => {
      toast.success('Update recorded');
      setMsRemarks('');
      setMsLocation('');
      setMsDocId('');
      setMsKey(crypto.randomUUID());
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const upload = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      fd.append('file', docFile!);
      fd.append('docType', docType);
      if (docTitle.trim()) fd.append('title', docTitle.trim());
      if (replaces) fd.append('replacesDocumentId', replaces);
      return api('/forwarder/documents', { method: 'POST', anonymous: true, form: fd });
    },
    onSuccess: () => {
      toast.success('Document uploaded');
      setDocFile(null);
      setDocTitle('');
      setReplaces('');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const complete = useMutation({
    mutationFn: () => api('/forwarder/complete', { method: 'POST', anonymous: true, body: {} }),
    onSuccess: () => {
      toast.success('Assignment marked completed');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const send = useMutation({
    mutationFn: () => api('/forwarder/messages', { method: 'POST', anonymous: true, body: { body: msg, kind: msgKind } }),
    onSuccess: () => {
      setMsg('');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const openDoc = async (id: string) => {
    const r = await api<{ url: string }>(`/forwarder/documents/${id}/link?mode=inline`, { anonymous: true });
    window.open(r.url, '_blank', 'noopener');
  };
  const logout = async () => {
    await api('/forwarder/logout', { method: 'POST', anonymous: true });
    window.location.href = '/forwarder-invite';
  };

  if (q.isLoading) return <Spinner label="Loading forwarder / carrier workspace…" />;
  if (q.isError)
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorState error={q.error} retry={() => void q.refetch()} />
        <p className="mt-3 text-center text-sm text-slate-600">Open the link from your invitation email again to get a new code.</p>
      </div>
    );
  const d = q.data!;
  const a = d.assignment;
  const s = d.shipment;
  const accepted = a.status === 'accepted';
  const awaiting = a.status === 'invited' || a.status === 'awaiting_response';
  const milestoneOptions = FORWARDER_MILESTONES.filter((m) => (m.modes as readonly string[]).includes(s.mode ?? 'other'));
  const ownDocs = d.documents.filter((x) => x.forwarderAssignmentId === a.id && x.status !== 'superseded');
  const startBookingEdit = () => {
    const b = d.booking;
    setBk(b ? { bookingRef: b.bookingRef, carrierName: b.carrierName ?? '', vesselName: b.vesselName ?? '', voyageNo: b.voyageNo ?? '', flightNo: b.flightNo ?? '', portOfLoading: b.portOfLoading ?? '', portOfDischarge: b.portOfDischarge ?? '', etd: b.etd ?? '', eta: b.eta ?? '', cutoffAt: b.cutoffAt ?? '', containerInfo: b.containerInfo ?? '', remarks: '', changeReason: '' } : { carrierName: a.carrierName ?? '', portOfLoading: s.loadingPort ?? '', portOfDischarge: s.destPort ?? '' });
    setEditingBooking(true);
  };
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setBk((v) => ({ ...v, [k]: e.target.value }));

  return (
    <div className="min-h-full bg-[#faf9f6]">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#0b1324] text-white">
        <div className="mx-auto flex h-15 max-w-4xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <CargoSyncMark size="sm" dark />
            <div className="min-w-0 border-l border-slate-700 pl-3 leading-tight">
              <p className="truncate font-mono text-sm font-semibold text-white">{s.ref} <span className="font-sans font-normal text-slate-300">· {a.companyName}</span></p>
              <p className="truncate text-xs text-slate-400">{forwarderRoleLabel(a.role)} workspace · {d.me.name}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={accepted ? 'success' : a.status === 'completed' ? 'success' : 'info'}>{(FORWARDER_ASSIGNMENT_STATUSES as Record<string, string>)[a.status] ?? a.status}</Badge>
            <Button variant="ghost" size="sm" className="text-slate-300 hover:bg-white/10 hover:text-white" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-5 px-4 py-6">
        <Card title="Shipment & your responsibility">
          <div className="grid gap-4 text-sm sm:grid-cols-2">
            <div>
              <p className="text-xs text-slate-500">Route</p>
              <p className="font-medium text-slate-900">
                {s.loadingPort || s.dispatchPlace || s.originCountry} → {s.destPort || s.destCountry || 'Destination not set'}
              </p>
              <p className="text-xs text-slate-600">
                {modeLabel(s.mode) || 'Mode not set'}
                {s.incoterm ? ` · ${s.incoterm}${s.incotermPlace ? ` ${s.incotermPlace}` : ''}` : ''}
                {s.cargoReadyDate ? ` · Cargo ready ${fmtDate(s.cargoReadyDate)}` : ''}
                {s.targetShipDate ? ` · Target ship ${fmtDate(s.targetShipDate)}` : ''}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Cargo</p>
              <p className="font-medium text-slate-900">{s.goodsDescription ?? 'Not specified'}</p>
              <p className="text-xs text-slate-600">
                {s.packages ?? '—'} {s.packageType ?? 'packages'}
                {s.grossWeightKg != null ? ` · ${s.grossWeightKg} kg gross` : ''}
                {s.volumeCbm != null ? ` · ${s.volumeCbm} CBM` : ''}
                {s.hsCode ? ` · HS ${s.hsCode}` : ''}
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Badge tone="info">{forwarderRoleLabel(a.role)}</Badge>
            {a.scope.map((x) => (
              <Badge key={x}>{forwarderScopeLabel(x)}</Badge>
            ))}
            {a.carrierName && <Badge>Carrier: {a.carrierName}</Badge>}
          </div>
          {a.bookingInstructions && (
            <div className="mt-3">
              <Notice tone="info" title="Booking instructions from the exporter">
                <p className="whitespace-pre-wrap">{a.bookingInstructions}</p>
              </Notice>
            </div>
          )}
        </Card>

        {awaiting && (
          <Card title="Do you accept this assignment?">
            <p className="mb-3 text-sm text-slate-600">Accepting tells the exporter you will handle the responsibilities above. You can then record the booking and milestones here.</p>
            {!showReject ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Button className="w-full" size="md" loading={respond.isPending && respond.variables === 'accept'} onClick={() => respond.mutate('accept')}>
                  Accept assignment
                </Button>
                <Button className="w-full" variant="secondary" onClick={() => setShowReject(true)}>
                  Reject
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <Field label="Reason for rejecting" required>{(id) => <Textarea id={id} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="e.g. No space on the requested sailing" />}</Field>
                <div className="flex gap-2">
                  <Button variant="danger" disabled={rejectReason.trim().length < 3} loading={respond.isPending} onClick={() => respond.mutate('reject')}>
                    Confirm rejection
                  </Button>
                  <Button variant="ghost" onClick={() => setShowReject(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </Card>
        )}

        {(accepted || a.status === 'completed') && (
          <Card
            title={d.booking ? `Booking (version ${d.booking.version})` : 'Booking'}
            actions={accepted && !editingBooking ? <Button size="sm" variant={d.booking ? 'secondary' : 'primary'} onClick={startBookingEdit}>{d.booking ? 'Update booking' : 'Record booking'}</Button> : null}
          >
            {!editingBooking && !d.booking && <p className="text-sm text-slate-600">No booking recorded yet. Record the booking reference once the carrier confirms space.</p>}
            {!editingBooking && d.booking && (
              <>
                <BookingSummary b={d.booking} mode={s.mode} />
                <p className="mt-2 text-xs text-slate-500">Recorded {fmtDateTime(d.booking.createdAt)} by {d.booking.recordedByName} · Forwarder / carrier reported</p>
                {d.bookingHistory.length > 0 && (
                  <details className="mt-3 text-xs text-slate-600">
                    <summary className="cursor-pointer">Earlier versions ({d.bookingHistory.length})</summary>
                    <ul className="mt-2 space-y-1">
                      {d.bookingHistory.map((h) => (
                        <li key={h.id}>v{h.version}: {h.bookingRef} · ETD {h.etd ?? '—'} · ETA {h.eta ?? '—'} · {fmtDateTime(h.createdAt)}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            )}
            {editingBooking && (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveBooking.mutate();
                }}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Booking reference" required>{(id) => <Input id={id} value={bk.bookingRef ?? ''} onChange={set('bookingRef')} required />}</Field>
                  <Field label="Carrier / shipping line / airline">{(id) => <Input id={id} value={bk.carrierName ?? ''} onChange={set('carrierName')} />}</Field>
                  {s.mode === 'air' ? (
                    <Field label="Flight number">{(id) => <Input id={id} value={bk.flightNo ?? ''} onChange={set('flightNo')} placeholder="e.g. EK 507" />}</Field>
                  ) : (
                    <>
                      <Field label="Vessel name">{(id) => <Input id={id} value={bk.vesselName ?? ''} onChange={set('vesselName')} />}</Field>
                      <Field label="Voyage number">{(id) => <Input id={id} value={bk.voyageNo ?? ''} onChange={set('voyageNo')} />}</Field>
                    </>
                  )}
                  <Field label={s.mode === 'air' ? 'Airport of departure' : 'Port of loading'}>{(id) => <Input id={id} value={bk.portOfLoading ?? ''} onChange={set('portOfLoading')} />}</Field>
                  <Field label={s.mode === 'air' ? 'Airport of destination' : 'Port of discharge'}>{(id) => <Input id={id} value={bk.portOfDischarge ?? ''} onChange={set('portOfDischarge')} />}</Field>
                  <Field label="Estimated departure (ETD)">{(id) => <Input id={id} type="date" value={bk.etd ?? ''} onChange={set('etd')} />}</Field>
                  <Field label="Estimated arrival (ETA)">{(id) => <Input id={id} type="date" value={bk.eta ?? ''} onChange={set('eta')} />}</Field>
                  <Field label="Cut-off (as told by carrier)" hint="e.g. Gate cut-off 12 Jan 18:00">{(id) => <Input id={id} value={bk.cutoffAt ?? ''} onChange={set('cutoffAt')} />}</Field>
                  {s.mode !== 'air' && <Field label="Container / equipment">{(id) => <Input id={id} value={bk.containerInfo ?? ''} onChange={set('containerInfo')} placeholder="e.g. 1 x 20GP" />}</Field>}
                </div>
                {d.booking && <Field label="Reason for the change" required hint="e.g. Rolled over to next vessel, carrier changed schedule">{(id) => <Input id={id} value={bk.changeReason ?? ''} onChange={set('changeReason')} required />}</Field>}
                <Field label="Remarks">{(id) => <Textarea id={id} value={bk.remarks ?? ''} onChange={set('remarks')} />}</Field>
                <div className="flex gap-2">
                  <Button type="submit" loading={saveBooking.isPending}>Save booking</Button>
                  <Button variant="ghost" onClick={() => setEditingBooking(false)}>Cancel</Button>
                </div>
                {d.booking && <p className="text-xs text-slate-500">The earlier version stays in the history; the exporter is notified of the change.</p>}
              </form>
            )}
          </Card>
        )}

        {accepted && (
          <Card title="Report a milestone">
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                recordMs.mutate();
              }}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="What happened">
                  {(id) => (
                    <Select id={id} value={msType} onChange={(e) => setMsType(e.target.value)}>
                      {milestoneOptions.map((m) => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="When it happened">{(id) => <Input id={id} type="datetime-local" value={msTime} max={nowLocal()} onChange={(e) => setMsTime(e.target.value)} />}</Field>
                <Field label="Location">{(id) => <Input id={id} value={msLocation} onChange={(e) => setMsLocation(e.target.value)} placeholder="e.g. Nhava Sheva (INNSA)" />}</Field>
                <Field label="Attach evidence (optional)">
                  {(id) => (
                    <Select id={id} value={msDocId} onChange={(e) => setMsDocId(e.target.value)}>
                      <option value="">No document</option>
                      {ownDocs.map((x) => (
                        <option key={x.id} value={x.id}>{x.title} (v{x.version})</option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
              <Field label="Remarks">{(id) => <Textarea id={id} value={msRemarks} onChange={(e) => setMsRemarks(e.target.value)} placeholder={msType === 'delay_reported' ? 'What is delayed, why, and the new expected date if known' : ''} />}</Field>
              <Button type="submit" className="w-full sm:w-auto" loading={recordMs.isPending}>Record update</Button>
              <p className="text-xs text-slate-500">Updates are shown to the exporter as &ldquo;Forwarder / carrier reported&rdquo;, or &ldquo;Evidence attached&rdquo; when you attach a document.</p>
            </form>
          </Card>
        )}

        <Card title={`Updates (${d.milestones.length})`}>
          {d.milestones.length === 0 ? (
            <p className="text-sm text-slate-600">No milestones reported yet.</p>
          ) : (
            <ol className="space-y-3">
              {d.milestones.map((m) => (
                <li key={m.id} className="border-l-2 border-slate-200 pl-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">{forwarderMilestoneLabel(m.type)}</span>
                    <Badge tone={m.type === 'delay_reported' ? 'warning' : m.documentId ? 'success' : 'neutral'}>{m.documentId ? 'Evidence attached' : 'Reported'}</Badge>
                  </div>
                  <p className="text-xs text-slate-500">
                    {fmtDateTime(m.occurredAt)}{m.location ? ` · ${m.location}` : ''} · entered {fmtDateTime(m.recordedAt)} by {m.recordedByName}
                  </p>
                  {m.remarks && <p className="mt-0.5 text-xs text-slate-700">{m.remarks}</p>}
                </li>
              ))}
            </ol>
          )}
          {accepted && d.milestones.some((m) => m.type === 'departed') && (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <Button variant="secondary" loading={complete.isPending} onClick={() => window.confirm('Mark your part of this shipment as completed?') && complete.mutate()}>
                Mark assignment completed
              </Button>
            </div>
          )}
        </Card>

        {(accepted || a.status === 'completed') && (
          <HandoverPanel
            side="forwarder"
            handovers={custodyQ.data ?? []}
            ownDocs={ownDocs}
            refreshKeys={[['forwarder-custody'], ['forwarder-ws']]}
            initiatePath={accepted ? '/forwarder/custody' : undefined}
            receivers={['external']}
            emptyText="Cargo handed to you by the transporter or CFS appears here for you to accept, accept with a discrepancy, or dispute."
          />
        )}

        <Card title="Documents">
          {(accepted || a.status === 'completed') && (
            <form
              className="mb-4 space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (docFile && docType) upload.mutate();
              }}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Document type" required>
                  {(id) => (
                    <Select id={id} value={docType} onChange={(e) => setDocType(e.target.value)} required>
                      <option value="">Choose…</option>
                      {d.allowedDocTypes.map((t) => (
                        <option key={t.id} value={t.id}>{t.label}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Replaces (new version of)">
                  {(id) => (
                    <Select id={id} value={replaces} onChange={(e) => setReplaces(e.target.value)}>
                      <option value="">— New document —</option>
                      {ownDocs.map((x) => (
                        <option key={x.id} value={x.id}>{x.title} (v{x.version})</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Title">{(id) => <Input id={id} value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="e.g. HBL draft for approval" />}</Field>
                <Field label="File (PDF or image, max size applies)" required>{(id) => <Input id={id} type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setDocFile(e.target.files?.[0] ?? null)} />}</Field>
              </div>
              <Button type="submit" size="sm" disabled={!docFile || !docType} loading={upload.isPending}>Upload</Button>
              <p className="text-xs text-slate-500">Only the document types that fit this shipment&apos;s mode and your role are offered. Nothing is mandatory here.</p>
            </form>
          )}
          {d.documents.length === 0 ? (
            <p className="text-sm text-slate-600">No documents yet. The exporter may share documents with you; they will appear here.</p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
              {d.documents.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">{x.title} <span className="text-xs font-normal text-slate-500">v{x.version}</span></p>
                    <p className="text-xs text-slate-500">{x.typeLabel} · {fmtBytes(x.sizeBytes)} · {x.uploaderType === 'exporter' ? 'Shared by exporter' : x.uploaderName} · {fmtDateTime(x.createdAt)}{x.status === 'superseded' ? ' · superseded' : ''}</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => void openDoc(x.id)}>View</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Messages with the exporter">
          {d.messages.length === 0 && <p className="mb-3 text-sm text-slate-600">No messages yet.</p>}
          <ul className="mb-3 space-y-2">
            {[...d.messages].reverse().map((m) => (
              <li key={m.id} className={`rounded-md p-2 text-sm ${m.authorType === 'forwarder' ? 'ml-6 bg-sky-50' : 'mr-6 bg-slate-100'}`}>
                <p className="text-xs text-slate-500">{m.authorName} · {fmtDateTime(m.createdAt)}{m.kind === 'clarification' ? ' · clarification request' : ''}</p>
                <p className="whitespace-pre-wrap text-slate-800">{m.body}</p>
              </li>
            ))}
          </ul>
          {a.status !== 'withdrawn' && a.status !== 'rejected' && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (msg.trim()) send.mutate();
              }}
            >
              <Textarea value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Write a message…" aria-label="Message" />
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input type="checkbox" checked={msgKind === 'clarification'} onChange={(e) => setMsgKind(e.target.checked ? 'clarification' : 'message')} /> This is a question the exporter must answer
                </label>
                <Button type="submit" size="sm" loading={send.isPending}>Send</Button>
              </div>
            </form>
          )}
        </Card>
        <p className="pb-6 text-center text-xs text-slate-500">This workspace covers one shipment only. CargoSync records what you report; it does not book cargo with carriers or verify schedules.</p>
      </div>
    </div>
  );
}
