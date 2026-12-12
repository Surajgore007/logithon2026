import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, Eye, FileText, Truck } from 'lucide-react';
import {
  TRANSPORT_DOC_TYPES, TRANSPORT_ISSUE_CATEGORIES, TRANSPORT_MILESTONES, VEHICLE_CATEGORIES, vehicleCategoryLabel,
} from '@softlink/shared';
import { api } from '@/lib/api';
import { fmtBytes, fmtDate, fmtDateTime, fmtNum } from '@/lib/format';
import { Badge, Button, Card, cx, DL, Empty, Field, Input, Modal, Notice, Select, Textarea, useToast, type Tone } from './ui';
import { sourceLabel } from './shipment';

export type TViewer = 'exporter' | 'transporter';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
export interface TransportDetail {
  assignment: Row & { id: string; status: string; statusLabel: string };
  shipment: Row;
  exporterName: string;
  invitation: Row | null;
  schedules: Row[];
  vehicles: Row[];
  milestones: Row[];
  handovers: Row[];
  issues: Row[];
  messages: Row[];
  documents: Row[];
  events: Row[];
  can: { withdraw: boolean; reissue: boolean; complete: boolean; recordHandover: boolean };
}

const ASSIGN_TONES: Record<string, Tone> = { invited: 'info', awaiting_response: 'warning', accepted: 'success', completed: 'success', rejected: 'danger', withdrawn: 'neutral', cancelled: 'neutral', expired: 'neutral' };
export const assignmentTone = (s: string): Tone => ASSIGN_TONES[s] ?? 'neutral';
const ACK_TONES: Record<string, Tone> = { awaiting: 'warning', acknowledged: 'success', disputed: 'danger', resolved: 'success' };
const ACK_LABEL: Record<string, string> = { awaiting: 'Awaiting acknowledgement', acknowledged: 'Acknowledged', disputed: 'Disputed', resolved: 'Resolved' };
const ISSUE_TONES: Record<string, Tone> = { open: 'warning', under_discussion: 'info', action_required: 'danger', resolved: 'success', closed: 'neutral' };
const SCH_LABEL: Record<string, [Tone, string]> = { proposed: ['warning', 'Proposed – awaiting exporter'], confirmed: ['success', 'Confirmed by exporter'], change_requested: ['danger', 'Change requested'], superseded: ['neutral', 'Superseded'] };
const fd = (e: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
const iso = (local: string) => (local ? new Date(local).toISOString() : '');
const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const num = (v: string | undefined) => (v === undefined || v === '' ? null : Number(v));

/** Paths differ for the exporter (/api/cr) and transporter (/api/transport) sides. */
export function transportPaths(viewer: TViewer, aid: string) {
  // The transporter has no account: its restricted session (cookie) is bound to one assignment, so no id is in the path.
  const base = viewer === 'exporter' ? `/cr/transport/${aid}` : '/transport';
  return {
    base,
    anonymous: viewer === 'transporter',
    docLink: (id: string, mode: string) => (viewer === 'exporter' ? `/cr/documents/${id}/link?mode=${mode}` : `/transport/documents/${id}/link?mode=${mode}`),
    issueStatus: (id: string) => (viewer === 'exporter' ? `/cr/transport/issues/${id}/status` : `/transport/issues/${id}/status`),
  };
}

/** One mutation helper for every action on the page: call, toast, refresh. */
function useAct(queryKey: unknown[], anonymous: boolean) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { path: string; body?: unknown; method?: string; form?: FormData; ok?: string; done?: () => void }) => api(v.path, { body: v.body, method: v.method as never, form: v.form, anonymous }),
    onSuccess: (_r, v) => {
      if (v.ok) toast.success(v.ok);
      v.done?.();
      void qc.invalidateQueries({ queryKey });
      void qc.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (e) => toast.error(e),
  });
}

function Section({ title, children, actions, id }: { title: ReactNode; children: ReactNode; actions?: ReactNode; id?: string }) {
  return (
    <Card id={id} title={title} actions={actions}>
      {children}
    </Card>
  );
}

const Source = ({ s }: { s: string }) => <span className="text-[11px] text-slate-500 italic">{sourceLabel(s)}</span>;

// ═════════════════════════════ the workspace ═════════════════════════════

export function TransportWorkspace({ viewer, d, queryKey }: { viewer: TViewer; d: TransportDetail; queryKey: unknown[] }) {
  const a = d.assignment;
  const p = transportPaths(viewer, a.id);
  const act = useAct(queryKey, p.anonymous);
  const toast = useToast();
  const [modal, setModal] = useState<null | { kind: string; row?: Row }>(null);
  const close = () => setModal(null);
  const active = a.status === 'accepted';
  const tr = viewer === 'transporter';
  const currentVehicle = d.vehicles.find((v) => v.current);
  const liveMs = d.milestones.filter((m) => !m.corrected);
  const transportDocs = d.documents.filter((x) => x.uploaderType === 'transporter' && x.status !== 'superseded');
  const openDoc = async (doc: Row, mode: 'inline' | 'attachment') => {
    const win = mode === 'inline' ? window.open('', '_blank') : null;
    try {
      const { url } = await api<{ url: string }>(p.docLink(doc.id, mode), { anonymous: p.anonymous });
      if (win) {
        win.opener = null;
        win.location.href = url;
        return;
      }
      const el = document.createElement('a');
      el.href = url;
      el.download = doc.filename;
      document.body.appendChild(el);
      el.click();
      el.remove();
    } catch (e) {
      win?.close();
      toast.error(e);
    }
  };

  return (
    <div className="space-y-4">
      {/* ── request ── */}
      <Section
        title={
          <span className="flex flex-wrap items-center gap-2">
            <Truck className="size-4" /> {tr ? `${d.shipment.ref} · ${d.exporterName}` : a.businessName}
            <Badge tone={assignmentTone(a.status)}>{a.statusLabel}</Badge>
          </span>
        }
      >
        <DL
          items={[
            ...(tr ? [] : ([['Contact', `${a.contactName} · ${a.email}${a.mobile ? ` · ${a.mobile}` : ''}`]] as [string, ReactNode][])),
            ['Pickup', a.pickupAddress],
            ['Delivery / handover', a.deliveryLocation],
            ['Requested pickup', [fmtDate(a.pickupDate), a.pickupWindow].filter((x) => x && x !== '—').join(', ') || '—'],
            ['Expected delivery', fmtDate(a.expectedDeliveryDate)],
            ['Cargo', [d.shipment.goodsDescription, d.shipment.packages ? `${d.shipment.packages} ${d.shipment.packageType ?? 'packages'}` : null, d.shipment.grossWeightKg ? `${fmtNum(d.shipment.grossWeightKg)} kg gross` : null, d.shipment.volumeCbm ? `${d.shipment.volumeCbm} CBM` : null].filter(Boolean).join(' · ') || '—'],
            ['Handling', a.handlingInstructions ?? '—'],
            ['Vehicle requirements', a.vehicleRequirements ?? '—'],
            ['Special instructions', a.specialInstructions ?? '—'],
            ...(a.responseDeadline ? ([['Respond by', fmtDate(a.responseDeadline)]] as [string, ReactNode][]) : []),
          ]}
        />
        {a.responseNote && <p className="mt-2 rounded bg-slate-50 px-2 py-1 text-xs text-slate-700"><b>{a.respondedByName}:</b> {a.responseNote}</p>}
        {a.closedReason && <p className="mt-2 rounded bg-slate-50 px-2 py-1 text-xs text-slate-700"><b>Closed:</b> {a.closedReason}</p>}
        {tr && a.status === 'awaiting_response' && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button loading={act.isPending} onClick={() => act.mutate({ path: `${p.base}/respond`, body: { decision: 'accept' }, ok: 'Assignment accepted' })}>Accept assignment</Button>
            <Button variant="secondary" onClick={() => setModal({ kind: 'reject' })}>Reject</Button>
            <Button variant="ghost" onClick={() => setModal({ kind: 'clarify' })}>Request clarification</Button>
          </div>
        )}
        {tr && active && d.can.complete && (
          <div className="mt-4">
            <Notice tone="success" title="Handover acknowledged">You can now mark this transport assignment complete.</Notice>
            <Button className="mt-2" loading={act.isPending} onClick={() => act.mutate({ path: `${p.base}/complete`, method: 'POST', ok: 'Assignment completed' })}>Mark assignment completed</Button>
          </div>
        )}
      </Section>

      {['accepted', 'completed'].includes(a.status) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* ── pickup schedule ── */}
          <Section title="Pickup schedule" actions={tr && active && <Button size="sm" onClick={() => setModal({ kind: 'schedule' })}>{d.schedules.length ? 'Propose new time' : 'Propose pickup'}</Button>}>
            {d.schedules.length === 0 ? (
              <Empty title="No pickup proposed yet">{tr ? 'Propose a pickup date and time for the exporter to confirm.' : 'The transporter has not proposed a pickup time yet.'}</Empty>
            ) : (
              <ul className="space-y-2">
                {d.schedules.map((s) => (
                  <li key={s.id} className={cx('rounded border p-2 text-sm', s.status === 'superseded' ? 'border-slate-100 text-slate-500' : 'border-slate-200')}>
                    <div className="flex flex-wrap items-center gap-2">
                      <b>{fmtDate(s.pickupDate)}, {s.timeWindow}</b>
                      <Badge tone={SCH_LABEL[s.status]?.[0] ?? 'neutral'}>{SCH_LABEL[s.status]?.[1] ?? s.status}</Badge>
                    </div>
                    <p className="text-xs text-slate-600">{s.address}{s.contactName && ` · contact ${s.contactName}`}{s.contactPhone && ` (${s.contactPhone})`}{s.loadingDuration && ` · loading ${s.loadingDuration}`}</p>
                    {s.instructions && <p className="text-xs text-slate-600">{s.instructions}</p>}
                    <p className="text-[11px] text-slate-400">Proposed by {s.proposedByName} · {fmtDateTime(s.createdAt)}</p>
                    {s.responseNote && <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900"><b>{s.respondedByName}:</b> {s.responseNote}</p>}
                    {!tr && s.status === 'proposed' && active && (
                      <div className="mt-2 flex gap-2">
                        <Button size="sm" loading={act.isPending} onClick={() => act.mutate({ path: `${p.base}/schedules/${s.id}/respond`, body: { decision: 'confirm' }, ok: 'Pickup confirmed' })}>Confirm</Button>
                        <Button size="sm" variant="secondary" onClick={() => setModal({ kind: 'schedule-change', row: s })}>Request change</Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {/* ── vehicle & driver ── */}
          <Section title="Vehicle & driver" actions={tr && active && <Button size="sm" onClick={() => setModal({ kind: 'vehicle' })}>{currentVehicle ? 'Change' : 'Allocate'}</Button>}>
            {!currentVehicle ? (
              <Empty title="No vehicle allocated yet">{tr ? 'Allocate the vehicle and driver before pickup.' : 'The transporter has not allocated a vehicle yet.'}</Empty>
            ) : (
              <>
                <DL
                  items={[
                    ['Vehicle', `${currentVehicle.regNo} · ${vehicleCategoryLabel(currentVehicle.category)}${currentVehicle.vehicleType ? ` · ${currentVehicle.vehicleType}` : ''}`],
                    ['Capacity', currentVehicle.capacity ?? '—'],
                    ['Ownership', currentVehicle.ownership === 'owned' ? 'Own vehicle' : 'Third-party / hired vehicle'],
                    ['Driver', `${currentVehicle.driverName} · ${currentVehicle.driverPhone}`],
                    ...(currentVehicle.driverLicence ? ([['Driving licence', currentVehicle.driverLicence]] as [string, ReactNode][]) : []),
                    ['Planned date', fmtDate(currentVehicle.plannedDate)],
                    ['Route', currentVehicle.plannedRoute ?? '—'],
                  ]}
                />
                <p className="mt-2 text-[11px] text-slate-500">Entered by the transporter ({currentVehicle.createdByName}, {fmtDateTime(currentVehicle.createdAt)}). Registration and licence are not checked against government records.</p>
              </>
            )}
            {d.vehicles.filter((v) => !v.current).length > 0 && (
              <details className="mt-2 text-xs text-slate-600">
                <summary className="cursor-pointer">Earlier allocations</summary>
                <ul className="mt-1 space-y-1">
                  {d.vehicles.filter((v) => !v.current).map((v) => (
                    <li key={v.id}>{v.regNo} · {v.driverName} · replaced {fmtDateTime(v.replacedAt)}</li>
                  ))}
                </ul>
                {d.vehicles.filter((v) => v.changeReason).map((v) => <p key={v.id + 'r'} className="mt-1">Change to {v.regNo}: “{v.changeReason}”</p>)}
              </details>
            )}
          </Section>
        </div>
      )}

      {['accepted', 'completed'].includes(a.status) && (
        <Section title="Transport progress" actions={tr && active && <Button size="sm" onClick={() => setModal({ kind: 'milestone' })}>Record update</Button>}>
          <p className="mb-3 text-xs text-slate-500">Updates are reported by the transporter. There is no GPS or live tracking; the time shown is when the transporter says the event happened.</p>
          {d.milestones.length === 0 ? (
            <Empty title="No transport updates yet" />
          ) : (
            <ol className="space-y-2">
              {d.milestones.map((m) => (
                <li key={m.id} className={cx('rounded border p-2 text-sm', m.corrected ? 'border-slate-100 text-slate-400 line-through decoration-slate-300' : 'border-slate-200')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <b>{m.label}</b>
                    {m.correctsId && <Badge tone="info">Correction</Badge>}
                    {m.corrected && <Badge>Corrected later</Badge>}
                    {m.acknowledged && <Badge tone="success">Pickup acknowledged by exporter</Badge>}
                    <Source s={m.source} />
                  </div>
                  <p className="text-xs text-slate-600">
                    Happened {fmtDateTime(m.occurredAt)} · recorded {fmtDateTime(m.recordedAt)} by {m.recordedByName}
                    {m.location && ` · ${m.location}`}
                    {m.packages != null && ` · ${m.packages} packages`}
                    {m.condition && ` · condition: ${m.condition}`}
                  </p>
                  {m.correctionReason && <p className="text-xs text-slate-600">Reason for correction: {m.correctionReason}</p>}
                  {m.remarks && <p className="text-xs text-slate-600">{m.remarks}</p>}
                  {m.documentId && (
                    <button type="button" className="text-xs underline" onClick={() => void openDoc({ id: m.documentId, filename: 'evidence' }, 'inline')}>View attached evidence</button>
                  )}
                  {!m.corrected && (
                    <div className="mt-1 flex gap-2">
                      {tr && active && <Button size="sm" variant="ghost" onClick={() => setModal({ kind: 'milestone', row: m })}>Correct</Button>}
                      {!tr && m.type === 'picked_up' && !m.acknowledged && (
                        <>
                          <Button size="sm" variant="secondary" loading={act.isPending} onClick={() => act.mutate({ path: `${p.base}/milestones/${m.id}/acknowledge`, method: 'POST', ok: 'Pickup acknowledged' })}>Acknowledge pickup</Button>
                          <Button size="sm" variant="ghost" onClick={() => setModal({ kind: 'issue', row: { category: 'cargo_discrepancy', description: `Pickup record of ${fmtDateTime(m.occurredAt)} is not correct: ` } })}>Dispute</Button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </Section>
      )}

      {['accepted', 'completed'].includes(a.status) && (
        <Section title="Delivery & handover" actions={tr && d.can.recordHandover && <Button size="sm" onClick={() => setModal({ kind: 'handover' })}>Record handover</Button>}>
          {d.handovers.length === 0 ? (
            <Empty title="No handover recorded yet">{tr ? (liveMs.some((m) => m.type === 'picked_up') ? 'When the cargo is handed over, record who received it.' : 'Record the pickup first.') : 'The transporter records the handover at the destination; you then acknowledge or dispute it.'}</Empty>
          ) : (
            <ul className="space-y-2">
              {d.handovers.map((h) => (
                <li key={h.id} className="rounded border border-slate-200 p-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <b>Handed to {h.receiverName}{h.receiverOrg && ` (${h.receiverOrg})`}</b>
                    <Badge tone={ACK_TONES[h.ackStatus] ?? 'neutral'}>{ACK_LABEL[h.ackStatus] ?? h.ackStatus}</Badge>
                    <Source s={h.documentId ? 'transporter_evidence' : 'transporter_reported'} />
                  </div>
                  <p className="text-xs text-slate-600">
                    {h.location} · {fmtDateTime(h.handedAt)}{h.packages != null && ` · ${h.packages} packages`}{h.condition && ` · condition: ${h.condition}`} · recorded by {h.recordedByName}
                  </p>
                  {h.remarks && <p className="text-xs text-slate-600">{h.remarks}</p>}
                  {h.documentId && <button type="button" className="text-xs underline" onClick={() => void openDoc({ id: h.documentId, filename: 'handover' }, 'inline')}>View handover document</button>}
                  {h.ackByName && <p className="mt-1 rounded bg-slate-50 px-2 py-1 text-xs text-slate-700"><b>{h.ackByName}</b> ({fmtDateTime(h.ackAt)}){h.ackNote && `: ${h.ackNote}`}</p>}
                  {!tr && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {h.ackStatus === 'awaiting' && <Button size="sm" loading={act.isPending} onClick={() => act.mutate({ path: `${p.base}/handovers/${h.id}/ack`, body: { decision: 'acknowledge' }, ok: 'Handover acknowledged' })}>Acknowledge handover</Button>}
                      {['awaiting', 'acknowledged'].includes(h.ackStatus) && <Button size="sm" variant="secondary" onClick={() => setModal({ kind: 'ack', row: { ...h, decision: 'dispute' } })}>Dispute</Button>}
                      {h.ackStatus === 'disputed' && <Button size="sm" variant="secondary" onClick={() => setModal({ kind: 'ack', row: { ...h, decision: 'resolve' } })}>Mark dispute resolved</Button>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-slate-500">A Proof of Delivery upload is evidence from the transporter; acknowledgement is a separate step by the exporter or receiving party.</p>
        </Section>
      )}

      {/* ── documents ── */}
      {['accepted', 'completed', 'awaiting_response'].includes(a.status) && (
        <Section title={`Transport documents (${transportDocs.length})`} actions={tr && ['accepted', 'completed'].includes(a.status) && <Button size="sm" onClick={() => setModal({ kind: 'upload' })}>Upload</Button>}>
          {d.documents.filter((x) => x.status !== 'superseded').length === 0 ? (
            <Empty title="No documents yet">{tr ? 'Upload the LR / Goods Receipt, E-Way Bill (if applicable), pickup receipt or Proof of Delivery.' : 'Documents the transporter uploads will appear here.'}</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {d.documents.filter((x) => x.status !== 'superseded').map((x) => {
                const older = d.documents.filter((o) => o.groupId === x.groupId && o.status === 'superseded');
                return (
                  <li key={x.id} className="py-2">
                    <div className="flex flex-wrap items-start gap-2">
                      <FileText className="mt-0.5 size-4 text-slate-400" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <b>{x.title}</b>
                          {x.version > 1 && <Badge>v{x.version}</Badge>}
                          {x.uploaderType === 'exporter' && <Badge tone="info">Shared by exporter</Badge>}
                          {!tr && x.uploaderType === 'transporter' && (x.sharedWithBroker ? <Badge tone="info">Shared with broker</Badge> : <Badge>Not shared with broker</Badge>)}
                        </div>
                        <p className="text-xs break-all text-slate-500">{x.typeLabel} · {x.filename} · {fmtBytes(x.sizeBytes)} · {x.uploaderName} · {fmtDateTime(x.createdAt)}{x.scanStatus === 'not_scanned' && ' · not malware-scanned'}</p>
                        {older.length > 0 && <p className="text-xs text-slate-500">Earlier versions: {older.map((o) => `v${o.version} (${fmtDateTime(o.createdAt)})`).join(', ')}</p>}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <Button size="sm" variant="secondary" onClick={() => void openDoc(x, 'inline')} aria-label={`View ${x.title}`}><Eye className="size-3.5" /></Button>
                        <Button size="sm" variant="secondary" onClick={() => void openDoc(x, 'attachment')} aria-label={`Download ${x.title}`}><Download className="size-3.5" /></Button>
                        {tr && x.uploaderType === 'transporter' && <Button size="sm" variant="ghost" onClick={() => setModal({ kind: 'upload', row: x })}>New version</Button>}
                        {!tr && x.uploaderType === 'transporter' && (
                          <Button size="sm" variant="ghost" loading={act.isPending} onClick={() => act.mutate({ path: `/cr/documents/${x.id}`, method: 'PATCH', body: { sharedWithBroker: !x.sharedWithBroker }, ok: x.sharedWithBroker ? 'No longer shared with broker' : 'Shared with broker' })}>
                            {x.sharedWithBroker ? 'Unshare with broker' : 'Share with broker'}
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-slate-500">An LR / Goods Receipt and an E-Way Bill are different documents. The platform does not generate either; it stores the copies the transporter uploads.</p>
        </Section>
      )}

      {/* ── issues ── */}
      {!['invited', 'expired'].includes(a.status) && (
        <Section title={`Issues (${d.issues.filter((i) => !['resolved', 'closed'].includes(i.status)).length} open)`} actions={['awaiting_response', 'accepted', 'completed'].includes(a.status) && <Button size="sm" variant="secondary" onClick={() => setModal({ kind: 'issue' })}>Report issue</Button>}>
          {d.issues.length === 0 ? (
            <Empty title="No issues reported" />
          ) : (
            <ul className="space-y-3">
              {d.issues.map((i) => (
                <li key={i.id} className="rounded border border-slate-200 p-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <b>{i.categoryLabel}</b>
                    <Badge tone={ISSUE_TONES[i.status] ?? 'neutral'}>{i.status.replace(/_/g, ' ')}</Badge>
                    <Badge tone={i.severity === 'high' ? 'danger' : i.severity === 'medium' ? 'warning' : 'neutral'}>{i.severity}</Badge>
                  </div>
                  <p className="text-xs text-slate-500">Reported by {i.reportedByName} · {fmtDateTime(i.createdAt)}</p>
                  <p className="mt-1 whitespace-pre-wrap">{i.description}</p>
                  {i.impact && <p className="text-xs text-slate-600">Expected impact: {i.impact}</p>}
                  {i.proposedResolution && <p className="text-xs text-slate-600">Proposed resolution: {i.proposedResolution}</p>}
                  {i.messages.length > 0 && (
                    <ul className="mt-2 space-y-1 border-l-2 border-slate-200 pl-2">
                      {i.messages.map((m: Row) => <li key={m.id} className="text-xs"><b>{m.authorName}</b> <span className="text-slate-400">{fmtDateTime(m.createdAt)}</span><br />{m.body}</li>)}
                    </ul>
                  )}
                  <IssueReply onSend={(body, status) => {
                    if (body) act.mutate({ path: `${p.base}/messages`, body: { body, issueId: i.id } });
                    if (status && status !== i.status) act.mutate({ path: p.issueStatus(i.id), body: { status }, ok: 'Issue updated' });
                  }} status={i.status} busy={act.isPending} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-slate-500">Reporting a delay does not change any planned dates. Agree a new pickup time through the schedule.</p>
        </Section>
      )}

      {/* ── messages ── */}
      {!['invited', 'expired'].includes(a.status) && (
        <Section title="Messages">
          {d.messages.length === 0 ? <p className="text-sm text-slate-500">No messages yet.</p> : (
            <ul className="mb-3 max-h-80 space-y-2 overflow-y-auto">
              {d.messages.map((m) => (
                <li key={m.id} className={cx('rounded px-2 py-1.5 text-sm', m.authorType === viewer ? 'ml-6 bg-slate-100' : 'mr-6 bg-blue-50')}>
                  <p className="text-[11px] text-slate-500">{m.authorName} · {m.authorType === 'exporter' ? 'Exporter' : 'Transporter'} · {fmtDateTime(m.createdAt)}{m.kind === 'clarification' && ' · clarification request'}</p>
                  <p className="whitespace-pre-wrap">{m.body}</p>
                </li>
              ))}
            </ul>
          )}
          {!['withdrawn', 'cancelled', 'rejected'].includes(a.status) && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const v = fd(e);
                act.mutate({ path: `${p.base}/messages`, body: { body: v.body }, done: () => form.reset() });
              }}
            >
              <Input name="body" required maxLength={4000} placeholder="Write a message" aria-label="Message" className="flex-1" />
              <Button type="submit" loading={act.isPending}>Send</Button>
            </form>
          )}
          <p className="mt-1 text-[11px] text-slate-500">Messages are shown in the app only; no email, SMS or WhatsApp is sent for them.</p>
        </Section>
      )}

      {/* ── activity ── */}
      <Section title="Transport activity">
        {d.events.length === 0 ? <p className="text-sm text-slate-500">No activity yet.</p> : (
          <ol className="space-y-2">
            {d.events.map((e) => (
              <li key={e.id} className="border-l-2 border-slate-200 pl-3 text-sm">
                <p>{e.summary}</p>
                <p className="text-[11px] text-slate-500">
                  {e.actorName} ({e.actorRole}) · recorded {fmtDateTime(e.at)}{e.occurredAt && ` · happened ${fmtDateTime(e.occurredAt)}`} · <Source s={e.source} />
                </p>
                {e.remarks && <p className="text-xs whitespace-pre-wrap text-slate-600">{e.remarks}</p>}
              </li>
            ))}
          </ol>
        )}
      </Section>

      <TransportModals modal={modal} close={close} d={d} p={p} act={act} />
    </div>
  );
}

function IssueReply({ onSend, status, busy }: { onSend: (body: string, status: string) => void; status: string; busy: boolean }) {
  const [body, setBody] = useState('');
  const [st, setSt] = useState(status);
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      <Input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply" aria-label="Reply to issue" className="min-w-40 flex-1" />
      <Select value={st} onChange={(e) => setSt(e.target.value)} aria-label="Issue status" className="w-auto">
        {['open', 'under_discussion', 'action_required', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
      </Select>
      <Button size="sm" variant="secondary" loading={busy} disabled={!body.trim() && st === status} onClick={() => { onSend(body.trim(), st); setBody(''); }}>Update</Button>
    </div>
  );
}

// ═════════════════════════════ forms ═════════════════════════════

function TransportModals({ modal, close, d, p, act }: { modal: null | { kind: string; row?: Row }; close: () => void; d: TransportDetail; p: ReturnType<typeof transportPaths>; act: ReturnType<typeof useAct> }) {
  const a = d.assignment;
  const k = modal?.kind;
  const row = modal?.row;
  const myDocs = d.documents.filter((x) => x.uploaderType === 'transporter' && x.status !== 'superseded');
  const submit = (path: string, body: unknown, ok: string) => act.mutate({ path, body, ok, done: close });
  const DocPick = () => (
    <Field label="Attach evidence (optional)" hint="Upload the file under Transport documents first.">
      {(id) => (
        <Select id={id} name="documentId" defaultValue="">
          <option value="">No document</option>
          {myDocs.map((x) => <option key={x.id} value={x.id}>{x.title} ({x.typeLabel})</option>)}
        </Select>
      )}
    </Field>
  );
  const footer = (form: string, label: string) => (
    <>
      <Button variant="secondary" onClick={close}>Cancel</Button>
      <Button type="submit" form={form} loading={act.isPending}>{label}</Button>
    </>
  );

  return (
    <>
      <Modal open={k === 'reject'} onClose={close} title="Reject assignment" footer={footer('f-reject', 'Reject')}>
        <form id="f-reject" onSubmit={(e) => { e.preventDefault(); submit(`${p.base}/respond`, { decision: 'reject', reason: fd(e).reason }, 'Assignment rejected'); }}>
          <Field label="Reason" required>{(id) => <Textarea id={id} name="reason" required minLength={3} maxLength={1000} />}</Field>
        </form>
      </Modal>

      <Modal open={k === 'clarify'} onClose={close} title="Request clarification" footer={footer('f-clarify', 'Send to exporter')}>
        <form id="f-clarify" onSubmit={(e) => { e.preventDefault(); submit(`${p.base}/messages`, { body: fd(e).body, kind: 'clarification' }, 'Clarification requested'); }}>
          <Field label="What do you need to know?" required>{(id) => <Textarea id={id} name="body" required maxLength={4000} />}</Field>
        </form>
      </Modal>

      <Modal open={k === 'schedule'} onClose={close} title="Propose pickup" footer={footer('f-sch', 'Send proposal')}>
        <form id="f-sch" className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit(`${p.base}/schedules`, fd(e), 'Pickup proposed to the exporter'); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Pickup date" required>{(id) => <Input id={id} name="pickupDate" type="date" required defaultValue={a.pickupDate ?? ''} />}</Field>
            <Field label="Time / window" required>{(id) => <Input id={id} name="timeWindow" required placeholder="10:00–12:00" defaultValue={a.pickupWindow ?? ''} />}</Field>
          </div>
          <Field label="Pickup address" required>{(id) => <Textarea id={id} name="address" required minLength={5} defaultValue={a.pickupAddress} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Contact at pickup">{(id) => <Input id={id} name="contactName" />}</Field>
            <Field label="Contact phone">{(id) => <Input id={id} name="contactPhone" type="tel" />}</Field>
          </div>
          <Field label="Expected loading time">{(id) => <Input id={id} name="loadingDuration" placeholder="e.g. 2 hours" />}</Field>
          <Field label="Instructions">{(id) => <Textarea id={id} name="instructions" />}</Field>
          {d.schedules.some((s) => s.status !== 'superseded') && <Notice tone="info">The earlier proposal stays in the history as superseded.</Notice>}
        </form>
      </Modal>

      <Modal open={k === 'schedule-change'} onClose={close} title="Request a different pickup" footer={footer('f-schc', 'Send')}>
        <form id="f-schc" onSubmit={(e) => { e.preventDefault(); submit(`${p.base}/schedules/${row?.id}/respond`, { decision: 'change', note: fd(e).note }, 'Change requested'); }}>
          <Field label="What should change?" required>{(id) => <Textarea id={id} name="note" required minLength={3} />}</Field>
        </form>
      </Modal>

      <Modal open={k === 'vehicle'} onClose={close} title="Vehicle & driver" wide footer={footer('f-veh', 'Save')}>
        <form id="f-veh" className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit(`${p.base}/vehicles`, fd(e), 'Vehicle and driver saved'); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Registration number" required hint="Format check only">{(id) => <Input id={id} name="regNo" required placeholder="MH 04 AB 1234" className="uppercase" />}</Field>
            <Field label="Category" required>{(id) => <Select id={id} name="category" required>{VEHICLE_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select>}</Field>
            <Field label="Vehicle type / body">{(id) => <Input id={id} name="vehicleType" placeholder="e.g. 32 ft closed body" />}</Field>
            <Field label="Capacity">{(id) => <Input id={id} name="capacity" placeholder="e.g. 9 tonnes" />}</Field>
            <Field label="Ownership" required>{(id) => <Select id={id} name="ownership"><option value="owned">Own vehicle</option><option value="third_party">Third-party / hired</option></Select>}</Field>
            <Field label="Planned date">{(id) => <Input id={id} name="plannedDate" type="date" />}</Field>
            <Field label="Driver name" required>{(id) => <Input id={id} name="driverName" required />}</Field>
            <Field label="Driver mobile" required>{(id) => <Input id={id} name="driverPhone" type="tel" required />}</Field>
            <Field label="Driving licence no. (optional)" hint="Only if the exporter needs it">{(id) => <Input id={id} name="driverLicence" />}</Field>
          </div>
          <Field label="Planned route">{(id) => <Textarea id={id} name="plannedRoute" />}</Field>
          {d.vehicles.some((v) => v.current) && <Field label="Reason for the change" required>{(id) => <Input id={id} name="changeReason" required minLength={3} />}</Field>}
          <p className="text-xs text-slate-500">Driver details are visible only to you and the exporter on this shipment.</p>
        </form>
      </Modal>

      <Modal open={k === 'milestone'} onClose={close} title={row ? `Correct: ${row.label}` : 'Record transport update'} footer={footer('f-ms', row ? 'Save correction' : 'Record')}>
        <form
          id="f-ms"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const v = fd(e);
            submit(`${p.base}/milestones`, { ...v, type: row ? row.type : v.type, occurredAt: iso(v.occurredAt!), packages: num(v.packages), correctsId: row?.id ?? null }, row ? 'Correction saved' : 'Update recorded');
          }}
        >
          {!row && (
            <Field label="What happened?" required>
              {(id) => (
                <Select id={id} name="type" required>
                  {TRANSPORT_MILESTONES.map((m) => <option key={m.id} value={m.id} disabled={d.milestones.some((x) => !x.corrected && x.type === m.id)}>{m.label}</option>)}
                </Select>
              )}
            </Field>
          )}
          <Field label="When did it happen?" required hint="Enter the actual time, even if you record it later.">{(id) => <Input id={id} name="occurredAt" type="datetime-local" required max={nowLocal()} defaultValue={nowLocal()} />}</Field>
          <Field label="Location">{(id) => <Input id={id} name="location" defaultValue={row?.location ?? ''} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Packages">{(id) => <Input id={id} name="packages" type="number" min={0} defaultValue={row?.packages ?? ''} />}</Field>
            <Field label="Cargo condition">{(id) => <Input id={id} name="condition" defaultValue={row?.condition ?? ''} />}</Field>
          </div>
          <Field label="Remarks">{(id) => <Textarea id={id} name="remarks" />}</Field>
          {row && <Field label="Reason for correction" required>{(id) => <Input id={id} name="correctionReason" required minLength={3} />}</Field>}
          <DocPick />
          {row && <Notice tone="info">The original record stays visible and is marked as corrected.</Notice>}
        </form>
      </Modal>

      <Modal open={k === 'handover'} onClose={close} title="Record handover" footer={footer('f-hnd', 'Record handover')}>
        <form id="f-hnd" className="space-y-3" onSubmit={(e) => { e.preventDefault(); const v = fd(e); submit(`${p.base}/handover`, { ...v, handedAt: iso(v.handedAt!), packages: num(v.packages) }, 'Handover recorded – acknowledgement requested'); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Received by" required>{(id) => <Input id={id} name="receiverName" required />}</Field>
            <Field label="Organisation">{(id) => <Input id={id} name="receiverOrg" placeholder="e.g. CFS, terminal, exporter's agent" />}</Field>
          </div>
          <Field label="Handover location" required>{(id) => <Input id={id} name="location" required defaultValue={a.deliveryLocation} />}</Field>
          <Field label="Handed over at" required>{(id) => <Input id={id} name="handedAt" type="datetime-local" required max={nowLocal()} defaultValue={nowLocal()} />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Packages handed over">{(id) => <Input id={id} name="packages" type="number" min={0} defaultValue={d.shipment.packages ?? ''} />}</Field>
            <Field label="Cargo condition">{(id) => <Input id={id} name="condition" />}</Field>
          </div>
          <Field label="Remarks">{(id) => <Textarea id={id} name="remarks" />}</Field>
          <DocPick />
        </form>
      </Modal>

      <Modal open={k === 'ack'} onClose={close} title={row?.decision === 'resolve' ? 'Resolve handover dispute' : 'Dispute handover'} footer={footer('f-ack', 'Save')}>
        <form id="f-ack" onSubmit={(e) => { e.preventDefault(); submit(`${p.base}/handovers/${row?.id}/ack`, { decision: row?.decision, note: fd(e).note }, 'Saved'); }}>
          <Field label={row?.decision === 'resolve' ? 'How was it resolved?' : 'What is wrong? (e.g. package count, damage)'} required>{(id) => <Textarea id={id} name="note" required minLength={3} />}</Field>
          {row?.decision !== 'resolve' && <p className="mt-2 text-xs text-slate-500">The transporter's record stays unchanged; your dispute is shown next to it.</p>}
        </form>
      </Modal>

      <Modal open={k === 'issue'} onClose={close} title="Report an issue" footer={footer('f-iss', 'Report')}>
        <form id="f-iss" className="space-y-3" onSubmit={(e) => { e.preventDefault(); const v = fd(e); submit(`${p.base}/issues`, { ...v, documentId: v.documentId || null }, 'Issue reported'); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Category" required>{(id) => <Select id={id} name="category" defaultValue={row?.category}>{TRANSPORT_ISSUE_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select>}</Field>
            <Field label="Severity">{(id) => <Select id={id} name="severity" defaultValue="medium"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></Select>}</Field>
          </div>
          <Field label="Description" required>{(id) => <Textarea id={id} name="description" required minLength={3} defaultValue={row?.description} />}</Field>
          <Field label="Expected impact">{(id) => <Input id={id} name="impact" />}</Field>
          <Field label="Proposed resolution">{(id) => <Input id={id} name="proposedResolution" />}</Field>
          {p.base.startsWith('/transport') && <DocPick />}
        </form>
      </Modal>

      <Modal open={k === 'upload'} onClose={close} title={row ? `New version of ${row.title}` : 'Upload transport document'} footer={footer('f-up', 'Upload')}>
        <form
          id="f-up"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (row) f.set('replacesDocumentId', row.id);
            act.mutate({ path: `${p.base}/documents`, form: f, ok: 'Document uploaded', done: close });
          }}
        >
          {!row && <Field label="Document type" required>{(id) => <Select id={id} name="docType" required>{TRANSPORT_DOC_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</Select>}</Field>}
          {row && <input type="hidden" name="docType" value={row.docType} />}
          <Field label="Title / description">{(id) => <Input id={id} name="title" defaultValue={row?.title ?? ''} placeholder="e.g. LR no. 4521" />}</Field>
          <Field label="File" required hint="PDF, image, Word or Excel; up to 20 MB">{(id) => <Input id={id} name="file" type="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.csv" />}</Field>
          {row && <p className="text-xs text-slate-500">Version {row.version} stays in the history.</p>}
        </form>
      </Modal>
    </>
  );
}
