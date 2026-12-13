import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, MapPin, ShieldCheck } from 'lucide-react';
import { CHECK_OUTCOMES, CUSTODY_PARTY_LABELS, CUSTODY_RESOLUTION_OUTCOMES, VERIFICATION_STATUSES, type CustodyPartyType } from '@softlink/shared';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { Badge, Button, Card, CardSkeleton, Empty, ErrorState, Field, Input, Modal, Notice, Select, Textarea, useToast, type Tone } from './ui';

/**
 * Digital custody handovers and the trust & evidence view.
 * The same component serves the exporter and every partner workspace; the server decides who may do what
 * (`can` flags) and enforces it again on every request.
 */

export type CustodySide = 'exporter' | 'transporter' | 'warehouse' | 'forwarder';
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
export interface HandoverView extends Row {
  id: string;
  ref: string;
  state: string;
  stateLabel: string;
  discrepancyStatus: string;
  statements: string[];
  verification: { status: keyof typeof VERIFICATION_STATUSES; evidence: number; acknowledgedBy: string | null; onBehalf: boolean };
  evidence: { id: string; title: string; docType: string; uploaderName: string }[];
  actions: { id: string; label: string; actorName: string; onBehalf: boolean; receivedPackages: number | null; remarks: string | null; at: string; documentIds: string[] }[];
  viewerRole: 'sender' | 'receiver' | 'exporter' | 'none';
  can: { decide: boolean; decideOnBehalf: boolean; respond: boolean; resolve: boolean; cancel: boolean };
}

const base = (s: CustodySide) => (s === 'exporter' ? '/cr' : s === 'transporter' ? '/transport' : `/${s}`);
const docLink = (s: CustodySide, id: string, mode: string) => `${base(s)}/documents/${id}/link?mode=${mode}`;
const STATE_TONE: Record<string, Tone> = { pending: 'warning', acknowledged: 'success', acknowledged_with_discrepancy: 'warning', disputed: 'danger', cancelled: 'neutral' };
const VER_TONE: Record<string, Tone> = { reported: 'neutral', evidence_attached: 'info', counterparty_acknowledged: 'success', independently_corroborated: 'success', disputed: 'danger' };
const CHECK_TONE: Record<string, Tone> = { ok: 'success', missing_evidence: 'warning', sequence_warning: 'warning', quantity_discrepancy: 'danger', identifier_mismatch: 'danger', time_location_warning: 'warning', conflicting_evidence: 'danger', manual_review: 'info' };
const fd = (e: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
const num = (v?: string) => (v === undefined || v === '' ? null : Number(v));
const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/-/g, '').slice(0, 32);

export function VerificationBadge({ status }: { status: keyof typeof VERIFICATION_STATUSES }) {
  return <Badge tone={VER_TONE[status] ?? 'neutral'}>{VERIFICATION_STATUSES[status] ?? status}</Badge>;
}

/** One-time location capture, only when the user ticks the box. Never continuous tracking. */
function GeoOption({ onChange }: { onChange: (g: Row | null) => void }) {
  const [state, setState] = useState<'off' | 'busy' | 'ok' | 'err'>('off');
  const toggle = (on: boolean) => {
    if (!on) { setState('off'); onChange(null); return; }
    if (!navigator.geolocation) { setState('err'); return; }
    setState('busy');
    navigator.geolocation.getCurrentPosition(
      (p) => { setState('ok'); onChange({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy), capturedAt: new Date().toISOString(), source: 'device' }); },
      () => { setState('err'); onChange(null); },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };
  return (
    <label className="flex items-start gap-2 text-xs text-slate-600">
      <input type="checkbox" className="mt-0.5" onChange={(e) => toggle(e.target.checked)} />
      <span>
        Attach my current location to this update
        {state === 'busy' && ' – getting location…'}
        {state === 'ok' && ' – captured'}
        {state === 'err' && ' – location unavailable or permission refused'}
        <span className="block text-[11px] text-slate-500">Captured once, when you submit. CargoSync does not track you.</span>
      </span>
    </label>
  );
}

function DocChoice({ docs, name = 'documentId' }: { docs: Row[]; name?: string }) {
  if (!docs.length) return <p className="text-xs text-slate-500">To attach evidence (photos, LR, gate-in slip, POD), upload it in your documents section first.</p>;
  return (
    <Field label="Attach evidence (optional)">
      {(id) => (
        <Select id={id} name={name} defaultValue="">
          <option value="">No document</option>
          {docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
        </Select>
      )}
    </Field>
  );
}

function useCustodyAct(side: CustodySide, keys: unknown[][]) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { path: string; body: unknown; ok: string; done?: () => void }) => api(v.path, { method: 'POST', body: v.body, anonymous: side !== 'exporter' }),
    onSuccess: (_r, v) => {
      toast.success(v.ok);
      v.done?.();
      for (const k of keys) void qc.invalidateQueries({ queryKey: k });
      void qc.invalidateQueries({ queryKey: ['trust'] });
    },
    onError: (e) => toast.error(e),
  });
}

// ═════════════════════════════ handover card ═════════════════════════════

export function HandoverCard({ h, side, ownDocs, refreshKeys }: { h: HandoverView; side: CustodySide; ownDocs: Row[]; refreshKeys: unknown[][] }) {
  const act = useCustodyAct(side, refreshKeys);
  const toast = useToast();
  const [modal, setModal] = useState<null | 'decide' | 'respond' | 'resolve' | 'cancel'>(null);
  const [decision, setDecision] = useState<'accept' | 'accept_with_discrepancy' | 'dispute'>('accept');
  const [geo, setGeo] = useState<Row | null>(null);
  const [idem, setIdem] = useState(key);
  const open = (m: typeof modal) => { setIdem(key()); setGeo(null); setDecision('accept'); setModal(m); };
  const close = () => setModal(null);
  const path = (a: string) => `${base(side)}/custody/${h.id}/${a}`;
  const openDoc = async (id: string) => {
    const win = window.open('', '_blank');
    try {
      const { url } = await api<{ url: string }>(docLink(side, id, 'inline'), { anonymous: side !== 'exporter' });
      if (win) { win.opener = null; win.location.href = url; }
    } catch (e) {
      win?.close();
      toast.error(e);
    }
  };
  const footer = (form: string, label: string) => (
    <>
      <Button variant="secondary" onClick={close}>Close</Button>
      <Button type="submit" form={form} loading={act.isPending}>{label}</Button>
    </>
  );
  const details = [
    h.location && ['Location', h.location],
    ['Reported handover time', fmtDateTime(h.handedAt)],
    ['Recorded in CargoSync', fmtDateTime(h.createdAt)],
    h.packages != null && ['Declared', `${h.packages} ${h.packageType ?? 'packages'}`],
    h.receivedPackages != null && ['Received', `${h.receivedPackages}`],
    h.quantity != null && ['Quantity', `${h.quantity} ${h.quantityUnit ?? ''}`],
    h.vehicleRegNo && ['Vehicle', h.vehicleRegNo],
    h.containerNo && ['Container', h.containerNo],
    h.sealNo && ['Seal (declared)', h.sealNo],
    h.receivedSealNo && ['Seal (received)', h.receivedSealNo],
    h.condition && ['Condition (sender)', h.condition],
    h.receivedCondition && ['Condition (receiver)', h.receivedCondition],
  ].filter(Boolean) as [string, string][];

  return (
    <li className="rounded-lg border border-slate-200 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-slate-500">{h.ref}</span>
        <b className="flex items-center gap-1">{h.fromName} <ArrowRight size={14} aria-hidden /> {h.toName}{h.toOrg && h.toOrg !== h.toName ? ` (${h.toOrg})` : ''}</b>
        <Badge tone={STATE_TONE[h.state] ?? 'neutral'}>{h.stateLabel}</Badge>
        {h.discrepancyStatus === 'open' && <Badge tone="danger">Discrepancy open</Badge>}
        {h.discrepancyStatus === 'resolved' && <Badge tone="success">Discrepancy resolved</Badge>}
        <VerificationBadge status={h.verification.status} />
      </div>
      <ul className="mt-2 space-y-0.5 text-xs text-slate-700">
        {h.statements.map((s) => <li key={s}>• {s}</li>)}
      </ul>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
        {details.map(([k, v]) => (
          <div key={k}><dt className="text-slate-500">{k}</dt><dd className="text-slate-800">{v}</dd></div>
        ))}
      </dl>
      {h.lat != null && <p className="mt-1 flex items-center gap-1 text-[11px] text-slate-500"><MapPin size={12} aria-hidden /> Location captured when the update was submitted ({h.lat.toFixed(4)}, {h.lng.toFixed(4)}{h.accuracyM ? `, ±${h.accuracyM} m` : ''}) – not continuous tracking.</p>}
      {h.remarks && <p className="mt-1 text-xs text-slate-600">Sender: {h.remarks}</p>}
      {h.decisionRemarks && <p className="mt-1 text-xs text-slate-600">Receiver: {h.decisionRemarks}</p>}
      {h.evidence.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {h.evidence.map((d) => <button key={d.id} type="button" className="text-xs underline" onClick={() => void openDoc(d.id)}>{d.title} <span className="text-slate-500">({d.uploaderName})</span></button>)}
        </div>
      )}
      <details className="mt-2">
        <summary className="cursor-pointer text-xs text-slate-500">History ({h.actions.length})</summary>
        <ol className="mt-1 space-y-1 border-l border-slate-200 pl-3 text-xs">
          {h.actions.map((a) => (
            <li key={a.id}>
              <b>{a.label}</b> – {a.actorName}{a.onBehalf ? ' (on behalf of a receiver not on CargoSync)' : ''} · {fmtDateTime(a.at)}
              {a.receivedPackages != null && ` · ${a.receivedPackages} received`}
              {a.remarks && <span className="block text-slate-600">{a.remarks}</span>}
            </li>
          ))}
        </ol>
      </details>
      <div className="mt-2 flex flex-wrap gap-2">
        {h.can.decide && <Button size="sm" onClick={() => open('decide')}>{h.can.decideOnBehalf ? 'Record receiver’s response' : 'Review & respond'}</Button>}
        {h.can.respond && <Button size="sm" variant="secondary" onClick={() => open('respond')}>Add response or evidence</Button>}
        {h.can.resolve && <Button size="sm" variant="secondary" onClick={() => open('resolve')}>Resolve discrepancy</Button>}
        {h.can.cancel && <Button size="sm" variant="ghost" onClick={() => open('cancel')}>Cancel report</Button>}
        {h.state === 'pending' && h.viewerRole === 'sender' && <span className="text-xs text-slate-500">Waiting for {h.toName} to confirm. You cannot acknowledge your own handover.</span>}
      </div>

      <Modal open={modal === 'decide'} onClose={close} title={`Respond to handover ${h.ref}`} footer={footer(`d-${h.id}`, 'Submit response')}>
        <form id={`d-${h.id}`} className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          const v = fd(e);
          act.mutate({ path: path('decision'), ok: 'Response recorded', done: close, body: {
            decision, receivedPackages: num(v.receivedPackages), receivedCondition: v.receivedCondition || null, receivedSealNo: v.receivedSealNo || null, remarks: v.remarks || null,
            documentIds: v.documentId ? [v.documentId] : [], geo, idempotencyKey: idem,
          } });
        }}>
          {h.can.decideOnBehalf && <Notice tone="info">The receiver ({h.toName}) is not on CargoSync. Record only what they confirmed to you; it is shown as recorded by you on their behalf.</Notice>}
          <fieldset className="space-y-1 text-sm">
            <legend className="mb-1 text-xs font-semibold text-slate-600">Your decision</legend>
            {([['accept', 'Accept – received as declared'], ['accept_with_discrepancy', 'Accept with discrepancy – received, but something differs'], ['dispute', 'Reject / dispute – not received, or a material disagreement']] as const).map(([id, l]) => (
              <label key={id} className="flex items-center gap-2"><input type="radio" name="decision" checked={decision === id} onChange={() => setDecision(id)} /> {l}</label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Packages actually received" hint={h.packages != null ? `Sender declared ${h.packages}` : undefined}>{(id) => <Input id={id} name="receivedPackages" type="number" min={0} defaultValue={h.packages ?? ''} />}</Field>
            {h.sealNo && <Field label="Seal number seen" hint={`Declared: ${h.sealNo}`}>{(id) => <Input id={id} name="receivedSealNo" defaultValue={h.sealNo} />}</Field>}
          </div>
          <Field label="Condition on receipt">{(id) => <Input id={id} name="receivedCondition" placeholder="e.g. intact, 2 cartons crushed" />}</Field>
          <Field label={decision === 'accept' ? 'Remarks' : 'What is different? (required)'} required={decision !== 'accept'}>{(id) => <Textarea id={id} name="remarks" required={decision !== 'accept'} minLength={decision === 'accept' ? undefined : 3} />}</Field>
          <DocChoice docs={ownDocs} />
          <GeoOption onChange={setGeo} />
        </form>
      </Modal>

      <Modal open={modal === 'respond'} onClose={close} title={`Respond on ${h.ref}`} footer={footer(`r-${h.id}`, 'Add response')}>
        <form id={`r-${h.id}`} className="space-y-3" onSubmit={(e) => { e.preventDefault(); const v = fd(e); act.mutate({ path: path('respond'), ok: 'Response added', done: close, body: { remarks: v.remarks, documentIds: v.documentId ? [v.documentId] : [], idempotencyKey: idem } }); }}>
          <Field label="Your response" required>{(id) => <Textarea id={id} name="remarks" required minLength={3} />}</Field>
          <DocChoice docs={ownDocs} />
          <p className="text-xs text-slate-500">Responses are added to the record. Nothing earlier is changed or removed.</p>
        </form>
      </Modal>

      <Modal open={modal === 'resolve'} onClose={close} title={`Resolve discrepancy on ${h.ref}`} footer={footer(`s-${h.id}`, 'Resolve')}>
        <form id={`s-${h.id}`} className="space-y-3" onSubmit={(e) => { e.preventDefault(); const v = fd(e); act.mutate({ path: path('resolve'), ok: 'Discrepancy resolved', done: close, body: { outcome: v.outcome, remarks: v.remarks, idempotencyKey: idem } }); }}>
          <Field label="Outcome" required>{(id) => <Select id={id} name="outcome">{CUSTODY_RESOLUTION_OUTCOMES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>}</Field>
          <Field label="How was it resolved?" required>{(id) => <Textarea id={id} name="remarks" required minLength={3} />}</Field>
          <p className="text-xs text-slate-500">The original discrepancy, quantities and all responses stay on record.</p>
        </form>
      </Modal>

      <Modal open={modal === 'cancel'} onClose={close} title={`Cancel handover report ${h.ref}`} footer={footer(`c-${h.id}`, 'Cancel report')}>
        <form id={`c-${h.id}`} onSubmit={(e) => { e.preventDefault(); act.mutate({ path: path('cancel'), ok: 'Report cancelled', done: close, body: { reason: fd(e).reason } }); }}>
          <Field label="Reason" required>{(id) => <Input id={id} name="reason" required minLength={3} />}</Field>
          <p className="mt-2 text-xs text-slate-500">Possible only while the receiver has not responded. The cancelled report stays in the history.</p>
        </form>
      </Modal>
    </li>
  );
}

// ═════════════════════════════ list + initiate ═════════════════════════════

export function HandoverPanel({
  side, handovers, ownDocs, refreshKeys, initiatePath, receivers, defaults, title = 'Custody handovers', emptyText,
}: {
  side: CustodySide;
  handovers: HandoverView[];
  ownDocs: Row[];
  refreshKeys: unknown[][];
  /** Where to POST a new handover; omit to hide the "Report handover" action. */
  initiatePath?: string;
  receivers?: CustodyPartyType[];
  defaults?: { location?: string | null; packages?: number | null; vehicleRegNo?: string | null };
  title?: string;
  emptyText?: string;
}) {
  const act = useCustodyAct(side, refreshKeys);
  const [open, setOpen] = useState(false);
  const [toType, setToType] = useState<CustodyPartyType>(receivers?.[0] ?? 'external');
  const [geo, setGeo] = useState<Row | null>(null);
  const [idem, setIdem] = useState(key);
  const close = () => setOpen(false);
  return (
    <Card title={title} actions={initiatePath && receivers?.length ? <Button size="sm" onClick={() => { setIdem(key()); setGeo(null); setOpen(true); }}>Report handover</Button> : undefined}>
      {handovers.length === 0 ? (
        <Empty title="No handovers recorded">{emptyText ?? 'When cargo passes from one party to another, the sender reports it here and the receiver confirms it in their own workspace.'}</Empty>
      ) : (
        <ul className="space-y-3">{handovers.map((h) => <HandoverCard key={h.id} h={h} side={side} ownDocs={ownDocs} refreshKeys={refreshKeys} />)}</ul>
      )}
      <p className="mt-3 text-[11px] text-slate-500">A handover is complete only when the receiving party confirms it. Photos and documents are evidence supplied by a party; CargoSync does not certify them.</p>
      {initiatePath && (
        <Modal open={open} onClose={close} title="Report a cargo handover" footer={<><Button variant="secondary" onClick={close}>Close</Button><Button type="submit" form={`ini-${side}`} loading={act.isPending}>Report handover</Button></>}>
          <form id={`ini-${side}`} className="space-y-3" onSubmit={(e) => {
            e.preventDefault();
            const v = fd(e);
            act.mutate({ path: initiatePath, ok: 'Handover reported – awaiting the receiver’s acknowledgement', done: close, body: {
              toType, toName: v.toName || null, toOrg: v.toOrg || null, location: v.location, handedAt: new Date(v.handedAt!).toISOString(), packages: num(v.packages), packageType: v.packageType || null,
              vehicleRegNo: v.vehicleRegNo || null, containerNo: v.containerNo || null, sealNo: v.sealNo || null, condition: v.condition || null, remarks: v.remarks || null,
              documentIds: v.documentId ? [v.documentId] : [], geo, idempotencyKey: idem,
            } });
          }}>
            <Field label="Handed over to" required>
              {(id) => <Select id={id} value={toType} onChange={(e) => setToType(e.target.value as CustodyPartyType)}>{(receivers ?? []).map((r) => <option key={r} value={r}>{r === 'external' ? 'Someone not on CargoSync (terminal, airline, consignee…)' : `The ${CUSTODY_PARTY_LABELS[r].toLowerCase()} on this shipment`}</option>)}</Select>}
            </Field>
            {toType === 'external' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Received by (name)" required>{(id) => <Input id={id} name="toName" required minLength={2} />}</Field>
                <Field label="Organisation">{(id) => <Input id={id} name="toOrg" />}</Field>
              </div>
            )}
            <Field label="Handover location" required>{(id) => <Input id={id} name="location" required minLength={2} defaultValue={defaults?.location ?? ''} />}</Field>
            <Field label="Handed over at" required>{(id) => <Input id={id} name="handedAt" type="datetime-local" required max={nowLocal()} defaultValue={nowLocal()} />}</Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Packages">{(id) => <Input id={id} name="packages" type="number" min={0} defaultValue={defaults?.packages ?? ''} />}</Field>
              <Field label="Package type">{(id) => <Input id={id} name="packageType" placeholder="cartons, pallets…" />}</Field>
              <Field label="Vehicle reg. no.">{(id) => <Input id={id} name="vehicleRegNo" defaultValue={defaults?.vehicleRegNo ?? ''} />}</Field>
              <Field label="Container no.">{(id) => <Input id={id} name="containerNo" placeholder="ABCD1234567" />}</Field>
              <Field label="Seal no.">{(id) => <Input id={id} name="sealNo" />}</Field>
              <Field label="Cargo condition">{(id) => <Input id={id} name="condition" />}</Field>
            </div>
            <Field label="Remarks">{(id) => <Textarea id={id} name="remarks" />}</Field>
            <DocChoice docs={ownDocs} />
            <GeoOption onChange={setGeo} />
            {toType === 'external' && <Notice tone="info">The receiver is not on CargoSync, so the exporter will record their confirmation on their behalf. A proof of delivery helps.</Notice>}
          </form>
        </Modal>
      )}
    </Card>
  );
}

// ═════════════════════════════ exporter: trust & evidence ═════════════════════════════

export function TrustPanel({ shipmentId, ownDocs }: { shipmentId: string; ownDocs: Row[] }) {
  const q = useQuery({ queryKey: ['trust', shipmentId], queryFn: () => api<Row>(`/cr/shipments/${shipmentId}/trust`) });
  if (q.isPending) return <CardSkeleton />;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const t = q.data!;
  const handovers = t.handovers as HandoverView[];
  return (
    <section id="trust" className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><ShieldCheck size={18} aria-hidden /> Trust & evidence</span>}>
        <p className="text-sm text-slate-600">For each update: who reported it, what evidence was supplied, who acknowledged it, and whether an independent source was checked. There is no overall “verified” score.</p>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <Badge tone={t.summary.pendingHandovers ? 'warning' : 'neutral'}>{t.summary.pendingHandovers} handover(s) awaiting receiver</Badge>
          <Badge tone={t.summary.openDiscrepancies ? 'danger' : 'neutral'}>{t.summary.openDiscrepancies} open discrepancy(ies)</Badge>
          <Badge tone={t.summary.issues ? 'warning' : 'success'}>{t.summary.issues ? `${t.summary.issues} consistency finding(s)` : 'No identified inconsistency'}</Badge>
          <Badge tone="neutral">{t.summary.corroborated} independently corroborated</Badge>
        </div>
        <ul className="mt-3 space-y-1 text-xs text-slate-600">
          <li><b>Customs:</b> {t.independentSources.customs}</li>
          <li><b>Carrier:</b> {t.independentSources.carrier}</li>
          <li><b>Custody:</b> {t.independentSources.custody}</li>
        </ul>
      </Card>

      <HandoverPanel
        side="exporter"
        handovers={handovers}
        ownDocs={ownDocs}
        refreshKeys={[['trust', shipmentId], ['shipment', shipmentId], ['transport', shipmentId], ['warehouse', shipmentId]]}
        initiatePath={`/cr/shipments/${shipmentId}/custody`}
        receivers={['transporter', 'warehouse', 'forwarder']}
        defaults={{ packages: t.shipment.packages }}
        emptyText="No physical handover recorded yet. When your factory hands cargo to the transporter, report it here; the transporter confirms it in their workspace."
      />

      <Card title="Consistency checks">
        <ul className="space-y-2">
          {(t.checks as Row[]).map((c, i) => (
            <li key={i} className="flex flex-wrap items-start gap-2 text-sm">
              <Badge tone={CHECK_TONE[c.outcome] ?? 'neutral'}>{CHECK_OUTCOMES[c.outcome as keyof typeof CHECK_OUTCOMES] ?? c.outcome}</Badge>
              <span className="flex-1 text-slate-700">{c.message}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-slate-500">Rule-based comparisons of what different parties recorded (sequence, quantities, identifiers, times, locations, duplicate files). Evaluated {fmtDateTime(t.evaluatedAt)}. A finding needs a person to review it; no finding is not proof.</p>
      </Card>

      <Card title="Milestone evidence">
        {(t.milestones as Row[]).length === 0 ? (
          <Empty title="No partner milestones yet">Updates from the transporter, warehouse, forwarder and Customs Broker will be listed here with their source and evidence.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="text-slate-500">
                <tr><th className="py-1 pr-3">Milestone</th><th className="pr-3">Reported by</th><th className="pr-3">Reported time</th><th className="pr-3">Recorded</th><th className="pr-3">Evidence</th><th>Status</th></tr>
              </thead>
              <tbody>
                {(t.milestones as Row[]).map((m) => (
                  <tr key={m.id} className={`border-t border-slate-100 align-top ${m.corrected ? 'opacity-60' : ''}`}>
                    <td className="py-1.5 pr-3">
                      <b>{m.label}</b>{m.corrected && ' (corrected)'}
                      {m.location && <span className="block text-slate-500">{m.location}</span>}
                      {m.geo && <span className="block text-slate-500">Location captured when submitted</span>}
                      {m.notes.map((n: string) => <span key={n} className="block text-slate-600">{n}</span>)}
                    </td>
                    <td className="pr-3">{m.reporter}<span className="block text-slate-500">{m.partyName}</span></td>
                    <td className="pr-3">{m.reportedAt ? (String(m.reportedAt).length <= 10 ? m.reportedAt : fmtDateTime(m.reportedAt)) : '–'}</td>
                    <td className="pr-3">{m.recordedAt ? fmtDateTime(m.recordedAt) : '–'}</td>
                    <td className="pr-3">{m.evidence.length ? m.evidence.map((e: Row) => e.title).join(', ') : <span className="text-slate-400">None</span>}</td>
                    <td>
                      <VerificationBadge status={m.status} />
                      {m.acknowledgedBy && <span className="block text-slate-500">Acknowledged by {m.acknowledgedBy}</span>}
                      {m.independentSource && <span className="block text-emerald-700">Matched by {m.independentSource}</span>}
                      {m.corroboration.some((c: Row) => c.outcome === 'conflicting') && <span className="block text-rose-700">Provider event does not match</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </section>
  );
}
