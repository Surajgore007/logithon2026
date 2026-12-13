import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, Eye, FileText, Paperclip, Upload } from 'lucide-react';
import { CR_DOC_STATUSES, CR_DOC_TYPES, CR_FIELD_LABELS, CR_MODES, CR_REQUEST_CATEGORIES, CR_REQUEST_STATUSES, CR_SHARE_BY_DEFAULT } from '@softlink/shared';
import { api, errorMessage } from '@/lib/api';
import { fmtBytes, fmtDate, fmtDateTime, fmtMoneyMinor, fmtNum, timeAgo } from '@/lib/format';
import type { Doc, InfoRequest, Milestone, Shipment, ShipmentDetail, ShipmentEvent, Viewer } from '@/lib/types';
import { Badge, Button, Card, cx, DL, Empty, Field, Input, Modal, Notice, Select, Textarea, useToast, type Tone } from './ui';

// ── vocabulary helpers ──
export const modeLabel = (m?: string | null) => CR_MODES.find((x) => x.id === m)?.label ?? '';

const DOC_TONES: Record<string, Tone> = { awaiting_review: 'info', reviewed: 'success', accepted: 'success', correction_requested: 'warning', superseded: 'neutral', uploaded: 'neutral' };
export const docTone = (s: string): Tone => DOC_TONES[s] ?? 'neutral';

export const milestoneTone = (s: string): Tone => {
  if (['completed', 'filed', 'issued', 'not_required', 'not_applicable'].includes(s)) return 'success';
  if (['correction_required', 'query_raised', 'follow_up_required', 'required'].includes(s)) return 'warning';
  if (['in_progress', 'preparing', 'pending', 'scheduled'].includes(s)) return 'info';
  return 'neutral';
};

const REQ_TONES: Record<string, Tone> = { open: 'warning', responded: 'info', broker_reviewing: 'info', resolved: 'success' };
export const requestTone = (s: string): Tone => REQ_TONES[s] ?? 'neutral';

export const sourceLabel = (s: string, actorType?: string) => {
  if (s === 'broker_reported') return 'Broker reported';
  if (s === 'broker_document') return 'Document uploaded by broker';
  if (s === 'transporter_reported') return 'Transporter reported';
  if (s === 'transporter_evidence') return 'Evidence attached by transporter';
  if (s === 'warehouse_reported') return 'Warehouse reported';
  if (s === 'warehouse_evidence') return 'Evidence attached by warehouse';
  if (s === 'forwarder_reported') return 'Forwarder / carrier reported';
  if (s === 'forwarder_evidence') return 'Evidence attached by forwarder / carrier';
  if (s === 'external_provider') return 'External provider reported';
  if (s === 'handover_disputed') return 'Handover disputed';
  if (s === 'receiving_party_ack') return 'Receiving party acknowledged';
  if (s === 'system' || actorType === 'system') return 'System';
  return 'Entered by exporter';
};

/** API paths differ between the exporter portal and the broker workspace. */
const paths = (viewer: Viewer, shipmentId: string) => ({
  docLink: (id: string, mode: string) => (viewer === 'exporter' ? `/cr/documents/${id}/link?mode=${mode}` : `/broker/documents/${id}/link?mode=${mode}`),
  upload: viewer === 'exporter' ? `/cr/shipments/${shipmentId}/documents` : '/broker/documents',
  reply: (id: string) => (viewer === 'exporter' ? `/cr/requests/${id}/messages` : `/broker/requests/${id}/messages`),
  detailKey: viewer === 'exporter' ? ['shipment', shipmentId] : ['broker-workspace'],
});

export function useInvalidateDetail(viewer: Viewer, shipmentId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: paths(viewer, shipmentId).detailKey });
    if (viewer === 'exporter') {
      void qc.invalidateQueries({ queryKey: ['overview'] });
      void qc.invalidateQueries({ queryKey: ['shipments'] });
    }
  };
}

/** Opens a document through a short-lived signed link, issued only after the server re-checks access. */
export function useOpenDoc(viewer: Viewer, shipmentId: string) {
  const toast = useToast();
  return async (doc: Pick<Doc, 'id' | 'filename'>, mode: 'inline' | 'attachment') => {
    // Open the tab synchronously (inside the click) so pop-up blockers allow it, then point it at the signed link.
    const win = mode === 'inline' ? window.open('', '_blank') : null;
    try {
      const { url } = await api<{ url: string }>(paths(viewer, shipmentId).docLink(doc.id, mode), { anonymous: viewer === 'broker' });
      if (win) {
        win.opener = null;
        win.location.href = url;
        return;
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      win?.close();
      toast.error(e);
    }
  };
}

// ── shipment facts ──
export function ShipmentFacts({ s, compact }: { s: Shipment; compact?: boolean }) {
  const groups: [string, [string, ReactNode][]][] = [
    [
      'Route',
      [
        ['Transport mode', modeLabel(s.mode)],
        ['Country of origin', s.originCountry],
        ['Destination country', s.destCountry],
        ['Place of dispatch', s.dispatchPlace],
        ['Port / airport of loading', s.loadingPort],
        ['Destination port / airport', s.destPort],
        ['Cargo-ready date', s.cargoReadyDate ? fmtDate(s.cargoReadyDate) : null],
        ['Target shipment date', s.targetShipDate ? fmtDate(s.targetShipDate) : null],
      ],
    ],
    [
      'Cargo',
      [
        ['Goods description', s.goodsDescription],
        ['HS code', s.hsCode ?? (s.hsNeedsConfirmation ? <Badge tone="warning">Needs broker confirmation</Badge> : null)],
        ['Quantity', s.quantity !== null ? `${fmtNum(s.quantity)} ${s.quantityUnit ?? ''}` : null],
        ['Packages', s.packages !== null ? `${fmtNum(s.packages)} ${s.packageType ?? ''}` : null],
        ['Gross weight', s.grossWeightKg !== null ? fmtNum(s.grossWeightKg, ' kg') : null],
        ['Net weight', s.netWeightKg !== null ? fmtNum(s.netWeightKg, ' kg') : null],
        ['Dimensions', s.dimensions],
        ['Volume', s.volumeCbm !== null ? fmtNum(s.volumeCbm, ' CBM') : null],
        ['Commercial value', s.valueMinor !== null ? fmtMoneyMinor(s.valueMinor, s.currency) : null],
        ['Invoice', s.invoiceNo ? `${s.invoiceNo}${s.invoiceDate ? ` dated ${fmtDate(s.invoiceDate)}` : ''}` : null],
        ['Country of origin of goods', s.goodsOriginCountry],
      ],
    ],
    [
      'Trade terms',
      [
        ['Incoterms rule', s.incoterm ? `${s.incoterm}${s.incotermPlace ? ` – ${s.incotermPlace}` : ''}` : null],
        ['Buyer PO reference', s.poRef],
        ['Other terms', s.otherTerms],
      ],
    ],
  ];
  return (
    <div className="space-y-5">
      {groups.map(([title, items]) => (
        <div key={title}>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">{title}</h3>
          <DL items={compact ? items.filter(([, v]) => v !== null && v !== '') : items} />
        </div>
      ))}
    </div>
  );
}

// ── upload dialog ──
export function UploadDialog({
  onClose, viewer, shipmentId, replaces, requestId, defaultType, onUploaded, title,
}: {
  onClose: () => void;
  viewer: Viewer;
  shipmentId: string;
  replaces?: Doc | null;
  requestId?: string;
  defaultType?: string;
  onUploaded?: (doc: Doc) => void;
  title?: string;
}) {
  const toast = useToast();
  const invalidate = useInvalidateDetail(viewer, shipmentId);
  const types = CR_DOC_TYPES.filter((t) => t.by === 'either' || t.by === viewer);
  const initialType = replaces?.docType ?? defaultType ?? types[0]!.id;
  const [docType, setDocType] = useState<string>(initialType);
  const [share, setShare] = useState<boolean>(replaces ? replaces.sharedWithBroker : !!requestId || CR_SHARE_BY_DEFAULT.includes(initialType));
  const [file, setFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [response, setResponse] = useState('');
  const m = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a file to upload');
      const f = new FormData();
      f.append('docType', docType);
      if (docTitle.trim()) f.append('title', docTitle.trim());
      f.append('sharedWithBroker', String(viewer === 'broker' ? true : share));
      if (replaces) f.append('replacesDocumentId', replaces.id);
      if (requestId) {
        f.append('requestId', requestId);
        f.append('responseText', response.trim() || `Uploaded ${file.name}`);
      }
      f.append('file', file);
      return api<Doc>(paths(viewer, shipmentId).upload, { form: f, anonymous: viewer === 'broker' });
    },
    onSuccess: (doc) => {
      toast.success(replaces ? `Version ${replaces.version + 1} uploaded` : 'Document uploaded');
      invalidate();
      onUploaded?.(doc);
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={title ?? (replaces ? `New version of ${replaces.title}` : 'Upload document')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={!file}>
            <Upload className="size-4" /> Upload
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {m.isError && <Notice tone="danger">{errorMessage(m.error)}</Notice>}
        {replaces && (
          <Notice tone="info">
            Version {replaces.version} stays in the history. The new file becomes the current version{replaces.sharedWithBroker ? ' and goes to the broker for review' : ''}.
          </Notice>
        )}
        {!replaces && (
          <Field label="Document type">
            {(id) => (
              <Select
                id={id}
                value={docType}
                onChange={(e) => {
                  setDocType(e.target.value);
                  if (viewer === 'exporter' && !requestId) setShare(CR_SHARE_BY_DEFAULT.includes(e.target.value));
                }}
              >
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {!replaces && <Field label="Title (optional)" hint="For example “Invoice INV-2026-118”.">{(id) => <Input id={id} value={docTitle} onChange={(e) => setDocTitle(e.target.value)} maxLength={200} />}</Field>}
        <Field label="File" hint="PDF, JPG, PNG, WEBP, HEIC, XLSX or DOCX.">
          {(id) => (
            <input
              id={id}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.docx"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="block w-full text-sm file:mr-3 file:rounded file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm"
            />
          )}
        </Field>
        {file && (
          <p className="text-xs text-slate-500">
            {file.name} · {fmtBytes(file.size)}
          </p>
        )}
        {requestId && <Field label="Note to the broker (optional)">{(id) => <Textarea id={id} value={response} onChange={(e) => setResponse(e.target.value)} maxLength={4000} />}</Field>}
        {viewer === 'exporter' && !replaces && (
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-1" checked={share} disabled={!!requestId} onChange={(e) => setShare(e.target.checked)} />
            <span>
              Share with the Customs Broker
              <span className="block text-xs text-slate-500">{requestId ? 'Documents sent in response to a request are always shared.' : 'Only shared documents are visible to the broker. You can change this later.'}</span>
            </span>
          </label>
        )}
        {viewer === 'broker' && <p className="text-xs text-slate-500">Documents you upload are visible to the exporter and labelled “Document uploaded by broker”.</p>}
      </div>
    </Modal>
  );
}

// ── documents ──
export function DocumentsPanel({ viewer, detail }: { viewer: Viewer; detail: ShipmentDetail }) {
  const sid = detail.shipment.id;
  const openDoc = useOpenDoc(viewer, sid);
  const invalidate = useInvalidateDetail(viewer, sid);
  const toast = useToast();
  const [upload, setUpload] = useState<{ replaces?: Doc } | null>(null);
  const [review, setReview] = useState<Doc | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const current = detail.documents.filter((d) => d.status !== 'superseded');
  const history = (g: string) => detail.documents.filter((d) => d.groupId === g && d.status === 'superseded').sort((a, b) => b.version - a.version);
  const share = useMutation({
    mutationFn: (d: Doc) => api(`/cr/documents/${d.id}`, { method: 'PATCH', body: { sharedWithBroker: !d.sharedWithBroker } }),
    onSuccess: () => invalidate(),
    onError: (e) => toast.error(e),
  });
  const shareT = useMutation({
    mutationFn: (d: Doc) => api(`/cr/documents/${d.id}/transporter-sharing`, { method: 'PATCH', body: { shared: !d.sharedWithTransporter } }),
    onSuccess: () => invalidate(),
    onError: (e) => toast.error(e),
  });
  const shareF = useMutation({
    mutationFn: (d: Doc) => api(`/cr/documents/${d.id}/forwarder-sharing`, { method: 'PATCH', body: { shared: !d.sharedWithForwarder } }),
    onSuccess: () => invalidate(),
    onError: (e) => toast.error(e),
  });
  const shareW = useMutation({
    mutationFn: (d: Doc) => api(`/cr/documents/${d.id}/warehouse-sharing`, { method: 'PATCH', body: { shared: !d.sharedWithWarehouse } }),
    onSuccess: () => invalidate(),
    onError: (e) => toast.error(e),
  });
  return (
    <Card
      id="documents"
      title={`Documents (${current.length})`}
      actions={
        <Button size="sm" onClick={() => setUpload({})}>
          <Upload className="size-3.5" /> Upload
        </Button>
      }
    >
      {viewer === 'exporter' && (
        <p className="mb-3 text-xs text-slate-500">
          Upload the documents you have. What else is needed depends on your goods, destination and contract. Your Customs Broker will request anything missing. A Commercial Invoice and Packing List (or a combined one) are the usual starting point.
        </p>
      )}
      {current.length === 0 ? (
        <Empty title="No documents yet">
          {viewer === 'exporter' ? 'Upload your commercial invoice and packing list to start.' : 'The exporter has not shared any documents yet. Use “Request information” if something is missing.'}
        </Empty>
      ) : (
        <ul className="divide-y divide-slate-100">
          {current.map((d) => {
            const old = history(d.groupId);
            const expanded = openGroups[d.groupId];
            return (
              <li key={d.id} className="py-3">
                <div className="flex flex-wrap items-start gap-3">
                  <FileText className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-900">{d.title}</span>
                      {d.version > 1 && <Badge>v{d.version}</Badge>}
                      <Badge tone={docTone(d.status)}>{(CR_DOC_STATUSES as Record<string, string>)[d.status] ?? d.status}</Badge>
                      {viewer === 'exporter' && d.uploaderType === 'exporter' && (d.sharedWithBroker ? <Badge tone="info">Shared with broker</Badge> : <Badge>Private</Badge>)}
                      {viewer === 'exporter' && d.uploaderType === 'exporter' && d.sharedWithTransporter && <Badge tone="info">Shared with transporter</Badge>}
                      {viewer === 'exporter' && d.uploaderType === 'exporter' && d.sharedWithWarehouse && <Badge tone="info">Shared with warehouse</Badge>}
                      {viewer === 'exporter' && d.uploaderType === 'exporter' && d.sharedWithForwarder && <Badge tone="info">Shared with forwarder</Badge>}
                      {d.uploaderType === 'broker' && <Badge tone="info">Uploaded by broker</Badge>}
                      {d.uploaderType === 'transporter' && <Badge tone="info">Uploaded by transporter</Badge>}
                      {d.uploaderType === 'warehouse' && <Badge tone="info">Uploaded by warehouse</Badge>}
                      {viewer === 'exporter' && d.uploaderType === 'transporter' && d.sharedWithBroker && <Badge tone="info">Shared with broker</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs break-all text-slate-500">
                      {d.typeLabel} · {d.filename} · {fmtBytes(d.sizeBytes)} · {d.uploaderName} · {fmtDateTime(d.createdAt)}
                      {d.scanStatus === 'not_scanned' && ' · not malware-scanned'}
                    </p>
                    {d.statusNote && (
                      <p className={cx('mt-1 rounded px-2 py-1 text-xs', d.status === 'correction_requested' ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700')}>
                        <b>{d.statusBy ?? 'Broker'}:</b> {d.statusNote}
                      </p>
                    )}
                    {old.length > 0 && (
                      <button type="button" className="mt-1 text-xs text-slate-600 underline" onClick={() => setOpenGroups({ ...openGroups, [d.groupId]: !expanded })}>
                        {expanded ? 'Hide' : 'Show'} {old.length} earlier version{old.length > 1 ? 's' : ''}
                      </button>
                    )}
                    {expanded && (
                      <ul className="mt-1 space-y-1 border-l-2 border-slate-200 pl-3">
                        {old.map((o) => (
                          <li key={o.id} className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                            v{o.version} · {o.filename} · {fmtDateTime(o.createdAt)} · superseded
                            {o.statusNote && <span className="text-slate-500">(“{o.statusNote}”)</span>}
                            <button type="button" className="underline" onClick={() => void openDoc(o, 'attachment')}>
                              Download
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="flex basis-full flex-wrap gap-1.5 pl-8">
                    <Button size="sm" variant="secondary" onClick={() => void openDoc(d, 'inline')} aria-label={`View ${d.title}`}>
                      <Eye className="size-3.5" /> View
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => void openDoc(d, 'attachment')} aria-label={`Download ${d.title}`}>
                      <Download className="size-3.5" />
                    </Button>
                    {d.uploaderType === viewer && (
                      <Button size="sm" variant={d.status === 'correction_requested' ? 'primary' : 'secondary'} onClick={() => setUpload({ replaces: d })}>
                        New version
                      </Button>
                    )}
                    {viewer === 'exporter' && d.uploaderType !== 'broker' && (
                      <Button size="sm" variant="ghost" loading={share.isPending && share.variables?.id === d.id} onClick={() => share.mutate(d)}>
                        {d.sharedWithBroker ? 'Stop sharing with broker' : 'Share with broker'}
                      </Button>
                    )}
                    {viewer === 'exporter' && d.uploaderType === 'exporter' && (
                      <>
                        <Button size="sm" variant="ghost" loading={shareT.isPending && shareT.variables?.id === d.id} onClick={() => shareT.mutate(d)}>
                          {d.sharedWithTransporter ? 'Stop sharing with transporter' : 'Share with transporter'}
                        </Button>
                        <Button size="sm" variant="ghost" loading={shareW.isPending && shareW.variables?.id === d.id} onClick={() => shareW.mutate(d)}>
                          {d.sharedWithWarehouse ? 'Stop sharing with warehouse' : 'Share with warehouse'}
                        </Button>
                        <Button size="sm" variant="ghost" loading={shareF.isPending && shareF.variables?.id === d.id} onClick={() => shareF.mutate(d)}>
                          {d.sharedWithForwarder ? 'Stop sharing with forwarder' : 'Share with forwarder'}
                        </Button>
                      </>
                    )}
                    {viewer === 'broker' && d.uploaderType === 'exporter' && (
                      <Button size="sm" onClick={() => setReview(d)}>
                        Review
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {detail.shipment.status === 'draft' && viewer === 'exporter' && (
        <p className="mt-3 text-xs text-slate-500">This shipment is a draft. Documents are stored privately and nobody else can see them until you create the shipment and invite a broker.</p>
      )}
      {upload && <UploadDialog onClose={() => setUpload(null)} viewer={viewer} shipmentId={sid} replaces={upload.replaces ?? null} />}
      {review && <ReviewDialog doc={review} onClose={() => setReview(null)} shipmentId={sid} />}
    </Card>
  );
}

function ReviewDialog({ doc, onClose, shipmentId }: { doc: Doc; onClose: () => void; shipmentId: string }) {
  const [status, setStatus] = useState<string>(doc.status === 'awaiting_review' || doc.status === 'uploaded' ? 'reviewed' : doc.status);
  const [note, setNote] = useState('');
  const invalidate = useInvalidateDetail('broker', shipmentId);
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api(`/broker/documents/${doc.id}/review`, { body: { status, note: note.trim() || null }, anonymous: true }),
    onSuccess: () => {
      toast.success('Review recorded');
      invalidate();
      onClose();
    },
  });
  const needNote = status === 'correction_requested';
  return (
    <Modal
      open
      onClose={onClose}
      title={`Review: ${doc.title}${doc.version > 1 ? ` (v${doc.version})` : ''}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={needNote && note.trim().length < 3}>
            Save review
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {m.isError && <Notice tone="danger">{errorMessage(m.error)}</Notice>}
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium text-slate-700">Outcome</legend>
          {(
            [
              ['reviewed', 'Reviewed', 'You have checked the document.'],
              ['accepted', 'Accepted for broker processing', 'You will use this document for the customs filing.'],
              ['correction_requested', 'Correction requested', 'The exporter must upload a corrected version.'],
              ['awaiting_review', 'Awaiting review', 'Not reviewed yet.'],
            ] as const
          ).map(([v, l, h]) => (
            <label key={v} className="flex items-start gap-2 text-sm">
              <input type="radio" name="review-status" className="mt-1" checked={status === v} onChange={() => setStatus(v)} />
              <span>
                {l}
                <span className="block text-xs text-slate-500">{h}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Field label={needNote ? 'What must be corrected?' : 'Note (optional)'} required={needNote}>
          {(id) => (
            <Textarea
              id={id}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={2000}
              placeholder={needNote ? 'Be specific, e.g. which field is wrong and what it should match.' : ''}
            />
          )}
        </Field>
        <p className="text-xs text-slate-500">Your review is a broker check, not a Customs approval. The exporter sees it as reported by you.</p>
      </div>
    </Modal>
  );
}

// ── customs progress ──
export function CustomsProgress({ viewer, detail, onEdit }: { viewer: Viewer; detail: ShipmentDetail; onEdit?: (m: Milestone) => void }) {
  const openDoc = useOpenDoc(viewer, detail.shipment.id);
  return (
    <Card id="customs" title="Customs progress">
      <p className="mb-3 text-xs text-slate-500">
        {viewer === 'exporter'
          ? 'Reported by your Customs Broker after they act through the authorised customs process. This platform does not connect to ICEGATE and does not independently verify these updates.'
          : 'Record progress after it happens in the authorised customs process. Conditional steps can be marked “not required” or “not applicable”. The exporter sees every update as reported by you.'}
      </p>
      <ol className="space-y-3">
        {detail.milestones.map((m, i) => {
          const ev = m.evidenceDocId ? detail.documents.find((d) => d.id === m.evidenceDocId) : null;
          return (
            <li key={m.type} className="rounded-md border border-slate-200 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900">
                    {i + 1}. {m.label}
                  </p>
                  <p className="text-xs text-slate-500">{m.help}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={milestoneTone(m.status)}>{m.statusLabel}</Badge>
                  {onEdit && (
                    <Button size="sm" variant="secondary" onClick={() => onEdit(m)}>
                      Update
                    </Button>
                  )}
                </div>
              </div>
              {(m.reference || m.eventDate || m.remarks || ev || m.evidenceException || m.updatedByName) && (
                <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-700">
                  {m.reference && (
                    <p>
                      {m.type === 'sb_filing' ? 'Shipping Bill No.' : 'Reference'}: <b>{m.reference}</b>
                    </p>
                  )}
                  {m.eventDate && <p>Date: {fmtDate(m.eventDate)}</p>}
                  {m.remarks && <p className="whitespace-pre-wrap">Remarks: {m.remarks}</p>}
                  {ev && (
                    <p>
                      Evidence:{' '}
                      <button type="button" className="underline" onClick={() => void openDoc(ev, 'inline')}>
                        {ev.title}
                      </button>
                    </p>
                  )}
                  {m.evidenceException && <p className="text-amber-800">No document attached. Reason recorded: {m.evidenceException}</p>}
                  {m.updatedByName && (
                    <p className="text-slate-500">
                      {sourceLabel(m.source ?? 'broker_reported')} · {m.updatedByName} · {fmtDateTime(m.updatedAt)}
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

// ── requests ──
export function RequestsPanel({ viewer, detail, actions }: { viewer: Viewer; detail: ShipmentDetail; actions?: ReactNode }) {
  const sid = detail.shipment.id;
  const openDoc = useOpenDoc(viewer, sid);
  const [showResolved, setShowResolved] = useState(false);
  const active = detail.requests.filter((r) => r.status !== 'resolved');
  const resolved = detail.requests.filter((r) => r.status === 'resolved');
  const docById = (id: string | null) => (id ? detail.documents.find((d) => d.id === id) : undefined);
  return (
    <Card id="requests" title={`Information requests & customs queries (${active.length} open)`} actions={actions}>
      {detail.requests.length === 0 ? (
        <Empty title="No requests">
          {viewer === 'exporter'
            ? 'When your broker needs a document or clarification, it will appear here.'
            : 'Use “Request information” to ask the exporter for a document or clarification, or record a customs query you received.'}
        </Empty>
      ) : (
        <div className="space-y-3">
          {active.map((r) => (
            <RequestItem key={r.id} r={r} viewer={viewer} shipmentId={sid} docById={docById} openDoc={openDoc} />
          ))}
          {resolved.length > 0 && (
            <button type="button" className="text-xs text-slate-600 underline" onClick={() => setShowResolved(!showResolved)}>
              {showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
            </button>
          )}
          {showResolved && resolved.map((r) => <RequestItem key={r.id} r={r} viewer={viewer} shipmentId={sid} docById={docById} openDoc={openDoc} />)}
        </div>
      )}
    </Card>
  );
}

function RequestItem({
  r, viewer, shipmentId, docById, openDoc,
}: {
  r: InfoRequest;
  viewer: Viewer;
  shipmentId: string;
  docById: (id: string | null) => Doc | undefined;
  openDoc: (d: Doc, m: 'inline' | 'attachment') => Promise<void>;
}) {
  const [reply, setReply] = useState('');
  const [uploading, setUploading] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const toast = useToast();
  const invalidate = useInvalidateDetail(viewer, shipmentId);
  const send = useMutation({
    mutationFn: () => api(paths(viewer, shipmentId).reply(r.id), { body: { body: reply.trim() }, anonymous: viewer === 'broker' }),
    onSuccess: () => {
      setReply('');
      toast.success(viewer === 'exporter' ? 'Response sent to the broker' : 'Reply sent');
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const setStatus = useMutation({
    mutationFn: (status: string) => api(`/broker/requests/${r.id}/status`, { body: { status, note: statusNote.trim() || null }, anonymous: true }),
    onSuccess: () => {
      setStatusNote('');
      invalidate();
    },
    onError: (e) => toast.error(e),
  });
  const cat = r.kind === 'customs_query' ? 'Customs query (reported by broker)' : CR_REQUEST_CATEGORIES.find((c) => c.id === r.category)?.label;
  const attach = docById(r.attachmentDocId);
  const exporterMustAct = viewer === 'exporter' && r.status === 'open';
  return (
    <article className={cx('rounded-md border p-3', exporterMustAct ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{r.title}</p>
          <p className="text-xs text-slate-500">
            {cat} · from {r.createdByName} · {fmtDateTime(r.createdAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {exporterMustAct && <Badge tone="warning">Action required</Badge>}
          <Badge tone={requestTone(r.status)}>{CR_REQUEST_STATUSES[r.status]}</Badge>
        </div>
      </div>
      <p className="mt-2 text-sm whitespace-pre-wrap text-slate-800">{r.details}</p>
      {r.requiredAction && (
        <p className="mt-1 text-sm text-slate-800">
          <b>Required from exporter:</b> {r.requiredAction}
        </p>
      )}
      {(r.dateReceived || r.responseDeadline) && (
        <p className="mt-1 text-xs text-slate-600">
          {r.dateReceived && <>Received by the broker on {fmtDate(r.dateReceived)}. </>}
          {r.responseDeadline && <>Response deadline stated in the query: {fmtDate(r.responseDeadline)}.</>}
        </p>
      )}
      {attach && (
        <p className="mt-1 text-xs">
          <Paperclip className="inline size-3" />{' '}
          <button type="button" className="underline" onClick={() => void openDoc(attach, 'inline')}>
            {attach.title}
          </button>
        </p>
      )}
      {r.messages.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-slate-100 pt-2">
          {r.messages.map((m) => {
            const d = docById(m.documentId);
            return (
              <li key={m.id} className={cx('rounded px-2 py-1.5 text-sm', m.authorType === 'exporter' ? 'bg-slate-50' : 'bg-blue-50/60')}>
                <p className="text-xs text-slate-500">
                  {m.authorName} ({m.authorType === 'exporter' ? 'exporter' : 'Customs Broker'}) · {fmtDateTime(m.createdAt)}
                </p>
                <p className="whitespace-pre-wrap text-slate-800">{m.body}</p>
                {d && (
                  <button type="button" className="mt-0.5 text-xs underline" onClick={() => void openDoc(d, 'inline')}>
                    <Paperclip className="inline size-3" /> {d.title}
                    {d.version > 1 ? ` (v${d.version})` : ''}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {r.status === 'resolved' ? (
        <p className="mt-2 text-xs text-emerald-800">
          Marked resolved by the broker {fmtDateTime(r.resolvedAt)}
          {r.resolution ? `: ${r.resolution}` : ''}
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          <Textarea
            aria-label={viewer === 'exporter' ? 'Your response' : 'Reply to the exporter'}
            placeholder={viewer === 'exporter' ? 'Write your response…' : 'Reply to the exporter…'}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            maxLength={4000}
            rows={2}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => send.mutate()} loading={send.isPending} disabled={!reply.trim()}>
              Send {viewer === 'exporter' ? 'response' : 'reply'}
            </Button>
            {viewer === 'exporter' && (
              <Button size="sm" variant="secondary" onClick={() => setUploading(true)}>
                <Upload className="size-3.5" /> Respond with a document
              </Button>
            )}
          </div>
          {viewer === 'broker' && (
            <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-2">
              <Input
                aria-label="Status note"
                placeholder={r.status === 'open' ? 'Resolution note (optional)' : 'Resolution note, or what is still needed'}
                value={statusNote}
                onChange={(e) => setStatusNote(e.target.value)}
                maxLength={2000}
              />
              <div className="flex flex-wrap gap-2">
                {r.status === 'responded' && (
                  <Button size="sm" variant="secondary" onClick={() => setStatus.mutate('broker_reviewing')} loading={setStatus.isPending}>
                    Mark: reviewing response
                  </Button>
                )}
                {r.status !== 'open' && (
                  <Button size="sm" variant="secondary" onClick={() => setStatus.mutate('open')} disabled={!statusNote.trim()} title="Write what is still needed first">
                    Re-open (more needed)
                  </Button>
                )}
                <Button size="sm" onClick={() => setStatus.mutate('resolved')} loading={setStatus.isPending}>
                  Mark resolved
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {uploading && <UploadDialog onClose={() => setUploading(false)} viewer="exporter" shipmentId={shipmentId} requestId={r.id} defaultType="other" title={`Respond to “${r.title}” with a document`} />}
    </article>
  );
}

// ── timeline ──
export function Timeline({ viewer, detail }: { viewer: Viewer; detail: ShipmentDetail }) {
  const openDoc = useOpenDoc(viewer, detail.shipment.id);
  const [all, setAll] = useState(false);
  const events: ShipmentEvent[] = detail.events;
  const shown = useMemo(() => (all ? events : events.slice(0, 25)), [all, events]);
  return (
    <Card id="activity" title="Activity timeline">
      {events.length === 0 ? (
        <Empty title="No activity yet">Actions by you and your broker are recorded here with who did what and when.</Empty>
      ) : (
        <>
          <div className="scrollbar-thin max-h-[480px] overflow-y-auto pr-2">
            <ol className="relative space-y-4 border-l border-[#12314f]/20 pl-4">
            {shown.map((e) => {
              const doc = e.documentId ? detail.documents.find((d) => d.id === e.documentId) : null;
              return (
                <li key={e.id} className="relative">
                  <span
                    className={cx('absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-2 ring-white', e.actorType === 'broker' ? 'bg-blue-600' : e.actorType === 'system' ? 'bg-slate-400' : 'bg-slate-800')}
                    aria-hidden
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm text-slate-900">{e.summary}</p>
                    {e.actorType === 'broker' && <Badge tone="info">Updated by Customs Broker</Badge>}
                    {viewer === 'exporter' && e.exporterActionRequired && <Badge tone="warning">Your action needed</Badge>}
                    {viewer === 'broker' && e.brokerActionRequired && <Badge tone="warning">For your review</Badge>}
                  </div>
                  <p className="text-xs text-slate-500">
                    {e.actorName} ({e.actorRole}) · {fmtDateTime(e.at)} · {timeAgo(e.at)} · Source: {sourceLabel(e.source, e.actorType)}
                  </p>
                  {e.remarks && <p className="mt-1 text-xs whitespace-pre-wrap text-slate-700">{e.remarks}</p>}
                  {e.eventType === 'shipment.updated' && <ChangeList prev={e.prevValue} next={e.newValue} />}
                  {doc && (
                    <button type="button" className="mt-0.5 text-xs underline" onClick={() => void openDoc(doc, 'inline')}>
                      <Paperclip className="inline size-3" /> {doc.title}
                      {doc.version > 1 ? ` (v${doc.version})` : ''}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
          </div>
          {events.length > 25 && (
            <Button size="sm" variant="ghost" className="mt-3" onClick={() => setAll(!all)}>
              {all ? 'Show recent only' : `Show all ${events.length} events`}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));
export function ChangeList({ prev, next }: { prev: unknown; next: unknown }) {
  const p = (prev ?? {}) as Record<string, unknown>;
  const n = (next ?? {}) as Record<string, unknown>;
  const keys = Object.keys(n);
  if (!keys.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-slate-700">
      {keys.map((k) => (
        <li key={k}>
          {CR_FIELD_LABELS[k] ?? k}: <span className="text-slate-500 line-through">{show(p[k])}</span> → <b>{show(n[k])}</b>
        </li>
      ))}
    </ul>
  );
}
