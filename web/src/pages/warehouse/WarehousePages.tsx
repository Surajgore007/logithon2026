import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CARGO_CONDITIONS, WAREHOUSE_ASSIGNMENT_STATUSES, WAREHOUSE_DOC_TYPES, WAREHOUSE_MILESTONES,
  warehouseMilestoneLabel, warehouseResponsibilityLabel,
} from '@softlink/shared';
import { api } from '@/lib/api';
import { fmtBytes, fmtDateTime } from '@/lib/format';
import { LIVE_MS } from '@/lib/hooks';
import { Badge, Button, Card, CargoSyncMark, ErrorState, Field, Input, Notice, Select, Spinner, Textarea, useToast } from '@/components/ui';

interface Workspace {
  me: { name: string; businessName: string };
  assignment: {
    id: string;
    status: string;
    facilityName: string;
    facilityAddress: string;
    expectedArrivalDate: string | null;
    expectedPackages: number | null;
    responsibility: string;
    stuffingLocation: string;
    handlingInstructions: string | null;
  };
  shipment: {
    id: string;
    ref: string;
    mode: string | null;
    originCountry: string | null;
    destCountry: string | null;
    dispatchPlace: string | null;
    loadingPort: string | null;
    destPort: string | null;
    goodsDescription: string | null;
    packages: number | null;
    packageType: string | null;
    grossWeightKg: number | null;
    volumeCbm: number | null;
    dimensions: string | null;
  };
  milestones: { id: string; type: string; occurredAt: string; packagesConfirmed: number | null; discrepancyCount: number | null; condition: string | null; containerNo: string | null; sealNo: string | null; remarks: string | null; source: string; recordedByName: string }[];
  handovers: { id: string; receiverName: string; receiverOrg: string | null; handedAt: string; packages: number | null; condition: string | null; containerNo: string | null; sealNo: string | null; ackStatus: string; ackNote: string | null }[];
  messages: { id: string; authorType: string; authorName: string; body: string; createdAt: string }[];
  documents: { id: string; docType: string; title: string; filename: string; sizeBytes: number; version: number; uploaderType: string; uploaderName: string; createdAt: string; status: string }[];
}

export function WarehouseWorkspacePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['warehouse-ws'], queryFn: () => api<Workspace>('/warehouse/workspace'), refetchInterval: LIVE_MS, retry: false });

  const [rejectReason, setRejectReason] = useState('');
  const [msType, setMsType] = useState<string>('gate_in');
  const [msTime, setMsTime] = useState(() => new Date().toISOString().slice(0, 16));
  const [msPackages, setMsPackages] = useState('');
  const [msDiscrepancy, setMsDiscrepancy] = useState('');
  const [msCondition, setMsCondition] = useState('');
  const [msContainer, setMsContainer] = useState('');
  const [msSeal, setMsSeal] = useState('');
  const [msRemarks, setMsRemarks] = useState('');
  const [msDocId, setMsDocId] = useState('');

  const [docType, setDocType] = useState<string>('cfs_gate_in_slip');
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);

  const [hReceiver, setHReceiver] = useState('');
  const [hOrg, setHOg] = useState('');
  const [hPackages, setHPackages] = useState('');
  const [hCondition, setHCondition] = useState('intact');
  const [hContainer, setHContainer] = useState('');
  const [hSeal, setHSeal] = useState('');
  const [hRemarks, setHRemarks] = useState('');

  const [msg, setMsg] = useState('');

  const refresh = () => void qc.invalidateQueries({ queryKey: ['warehouse-ws'] });

  const respond = useMutation({
    mutationFn: (decision: 'accept' | 'reject') =>
      api('/warehouse/respond', { method: 'POST', body: { decision, reason: decision === 'reject' ? rejectReason : null } }),
    onSuccess: () => {
      toast.success('Response recorded');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const recordMs = useMutation({
    mutationFn: () =>
      api('/warehouse/milestones', {
        method: 'POST',
        body: {
          type: msType,
          occurredAt: new Date(msTime).toISOString(),
          packagesConfirmed: msPackages ? Number(msPackages) : null,
          discrepancyCount: msDiscrepancy ? Number(msDiscrepancy) : null,
          condition: msCondition || null,
          containerNo: msContainer || null,
          sealNo: msSeal || null,
          remarks: msRemarks || null,
          documentId: msDocId || null,
        },
      }),
    onSuccess: () => {
      setMsRemarks('');
      setMsDocId('');
      toast.success('Warehouse update recorded');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const uploadDoc = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      fd.append('file', docFile!);
      fd.append('docType', docType);
      if (docTitle.trim()) fd.append('title', docTitle.trim());
      return api('/warehouse/documents', { method: 'POST', form: fd });
    },
    onSuccess: () => {
      setDocFile(null);
      setDocTitle('');
      toast.success('Document uploaded privately');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const handover = useMutation({
    mutationFn: () =>
      api('/warehouse/handover', {
        method: 'POST',
        body: {
          receiverName: hReceiver,
          receiverOrg: hOrg || null,
          packages: hPackages ? Number(hPackages) : null,
          condition: hCondition || null,
          containerNo: hContainer || null,
          sealNo: hSeal || null,
          remarks: hRemarks || null,
        },
      }),
    onSuccess: () => {
      setHReceiver('');
      setHOg('');
      setHRemarks('');
      toast.success('Handover reported – awaiting receiving party acknowledgement');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const complete = useMutation({
    mutationFn: () => api('/warehouse/complete', { method: 'POST' }),
    onSuccess: () => {
      toast.success('Assignment marked completed');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const sendMsg = useMutation({
    mutationFn: () => api('/warehouse/messages', { method: 'POST', body: { body: msg, kind: 'message' } }),
    onSuccess: () => {
      setMsg('');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const logout = async () => {
    await api('/warehouse/logout', { method: 'POST' });
    window.location.href = '/warehouse-invite';
  };

  const openDoc = async (docId: string) => {
    const r = await api<{ url: string }>(`/warehouse/documents/${docId}/link?mode=inline`);
    window.open(r.url, '_blank', 'noopener');
  };

  if (q.isLoading) return <Spinner label="Loading Warehouse / CFS workspace…" />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;

  const d = q.data!;
  const a = d.assignment;
  const s = d.shipment;
  const accepted = a.status === 'accepted';
  const awaiting = a.status === 'invited' || a.status === 'awaiting_response';

  return (
    <div className="min-h-full bg-[#faf9f6]">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#0b1324] text-white">
        <div className="mx-auto flex h-15 max-w-4xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <CargoSyncMark size="sm" dark />
            <div className="min-w-0 border-l border-slate-700 pl-3 leading-tight">
              <p className="truncate font-mono text-sm font-semibold text-white">{s.ref} <span className="font-sans font-normal text-slate-300">· {a.facilityName}</span></p>
              <p className="truncate text-xs text-slate-400">Warehouse / CFS Workspace · {d.me.name}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={accepted ? 'success' : 'info'}>{(WAREHOUSE_ASSIGNMENT_STATUSES as Record<string, string>)[a.status] ?? a.status}</Badge>
            <Button variant="ghost" size="sm" className="text-slate-300 hover:bg-white/10 hover:text-white" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-4xl space-y-5 px-4 py-6">

      <Card title="Assigned shipment &amp; facility scope">
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs text-slate-500">Cargo</p>
            <p className="font-medium text-slate-900">{s.goodsDescription ?? 'Not specified'}</p>
            <p className="text-xs text-slate-600">
              {a.expectedPackages ?? s.packages ?? '—'} {s.packageType ?? 'packages'}
              {s.grossWeightKg != null ? ` · ${s.grossWeightKg} kg` : ''}
              {s.volumeCbm != null ? ` · ${s.volumeCbm} CBM` : ''}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Origin &amp; Facility</p>
            <p className="font-medium text-slate-900">{a.facilityAddress}</p>
            <p className="text-xs text-slate-600">
              {s.dispatchPlace ? `From: ${s.dispatchPlace} · ` : ''}
              {warehouseResponsibilityLabel(a.responsibility)} · Stuffing: {a.stuffingLocation.toUpperCase()}
              {a.expectedArrivalDate ? ` · Expected arrival: ${a.expectedArrivalDate}` : ''}
            </p>
          </div>
        </div>
        {a.handlingInstructions && (
          <div className="mt-3">
            <Notice tone="info">
              <b>Instructions:</b> {a.handlingInstructions}
            </Notice>
          </div>
        )}
      </Card>

      {awaiting && (
        <Card title="Respond to assignment">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => respond.mutate('accept')} loading={respond.isPending}>
                Accept assignment
              </Button>
            </div>
            <div className="border-t border-slate-100 pt-3">
              <Field label="Or reject with reason">
                {(id) => <Input id={id} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Reason if rejecting…" />}
              </Field>
              <Button className="mt-2" variant="danger" size="sm" disabled={rejectReason.trim().length < 3} loading={respond.isPending} onClick={() => respond.mutate('reject')}>
                Reject assignment
              </Button>
            </div>
          </div>
        </Card>
      )}

      {accepted && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Record receiving, staging or stuffing">
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                recordMs.mutate();
              }}
            >
              <Field label="Event">
                {(id) => (
                  <Select id={id} value={msType} onChange={(e) => setMsType(e.target.value)}>
                    {WAREHOUSE_MILESTONES.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Actual date &amp; time">{(id) => <Input id={id} type="datetime-local" value={msTime} onChange={(e) => setMsTime(e.target.value)} required />}</Field>
                <Field label="Package count">{(id) => <Input id={id} type="number" min={0} value={msPackages} onChange={(e) => setMsPackages(e.target.value)} />}</Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Cargo condition">
                  {(id) => (
                    <Select id={id} value={msCondition} onChange={(e) => setMsCondition(e.target.value)}>
                      <option value="">Not specified</option>
                      {CARGO_CONDITIONS.map((c) => (
                        <option key={c} value={c}>{c.replace('_', ' ')}</option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Shortage / damage count">{(id) => <Input id={id} type="number" min={0} value={msDiscrepancy} onChange={(e) => setMsDiscrepancy(e.target.value)} />}</Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Container no. (if applicable)">{(id) => <Input id={id} value={msContainer} onChange={(e) => setMsContainer(e.target.value)} />}</Field>
                <Field label="Seal no. (if applicable)">{(id) => <Input id={id} value={msSeal} onChange={(e) => setMsSeal(e.target.value)} />}</Field>
              </div>
              {d.documents.filter((x) => x.uploaderType === 'warehouse').length > 0 && (
                <Field label="Attach warehouse evidence">
                  {(id) => (
                    <Select id={id} value={msDocId} onChange={(e) => setMsDocId(e.target.value)}>
                      <option value="">None</option>
                      {d.documents.filter((x) => x.uploaderType === 'warehouse').map((x) => (
                        <option key={x.id} value={x.id}>{x.title} (v{x.version})</option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              <Field label="Remarks">{(id) => <Textarea id={id} value={msRemarks} onChange={(e) => setMsRemarks(e.target.value)} />}</Field>
              <Button type="submit" loading={recordMs.isPending}>Record update</Button>
            </form>
          </Card>

          <Card title="Digital handover &amp; completion">
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                handover.mutate();
              }}
            >
              <div className="grid grid-cols-2 gap-2">
                <Field label="Receiving party name" required>{(id) => <Input id={id} value={hReceiver} onChange={(e) => setHReceiver(e.target.value)} required />}</Field>
                <Field label="Receiving company">{(id) => <Input id={id} value={hOrg} onChange={(e) => setHOg(e.target.value)} />}</Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Packages handed over">{(id) => <Input id={id} type="number" min={0} value={hPackages} onChange={(e) => setHPackages(e.target.value)} />}</Field>
                <Field label="Condition">{(id) => <Input id={id} value={hCondition} onChange={(e) => setHCondition(e.target.value)} />}</Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Container no.">{(id) => <Input id={id} value={hContainer} onChange={(e) => setHContainer(e.target.value)} />}</Field>
                <Field label="Seal no.">{(id) => <Input id={id} value={hSeal} onChange={(e) => setHSeal(e.target.value)} />}</Field>
              </div>
              <Field label="Handover remarks">{(id) => <Textarea id={id} value={hRemarks} onChange={(e) => setHRemarks(e.target.value)} />}</Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" loading={handover.isPending}>Report handover</Button>
                <Button variant="secondary" loading={complete.isPending} onClick={() => complete.mutate()}>
                  Mark assignment completed
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      <Card title="Documents &amp; evidence">
        {accepted && (
          <form
            className="mb-4 grid gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (docFile) uploadDoc.mutate();
            }}
          >
            <Select value={docType} onChange={(e) => setDocType(e.target.value)}>
              {WAREHOUSE_DOC_TYPES.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </Select>
            <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="Title (optional)" />
            <input type="file" onChange={(e) => setDocFile(e.target.files?.[0] ?? null)} className="text-xs" required />
            <Button type="submit" loading={uploadDoc.isPending} disabled={!docFile}>Upload evidence</Button>
          </form>
        )}
        {d.documents.length === 0 ? (
          <p className="text-sm text-slate-500">No documents shared or uploaded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {d.documents.map((doc) => (
              <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <div>
                  <span className="font-medium text-slate-900">{doc.title}</span> <span className="text-xs text-slate-500">(v{doc.version}) · {fmtBytes(doc.sizeBytes)} · {doc.uploaderName}</span>
                </div>
                <Button size="sm" variant="ghost" onClick={() => void openDoc(doc.id)}>View</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Warehouse milestone timeline">
        {d.milestones.length === 0 ? (
          <p className="text-sm text-slate-500">No warehouse milestones recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {d.milestones.map((m) => (
              <li key={m.id} className="py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">{warehouseMilestoneLabel(m.type)}</span>
                  <span className="text-xs text-slate-500">{fmtDateTime(m.occurredAt)} · {m.recordedByName}</span>
                </div>
                {m.remarks && <p className="mt-0.5 text-xs text-slate-600">{m.remarks}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Messages with exporter">
        <div className="mb-3 space-y-2">
          {d.messages.map((m) => (
            <div key={m.id} className="rounded bg-slate-50 p-2 text-sm">
              <p className="text-xs text-slate-500">{m.authorName} · {fmtDateTime(m.createdAt)}</p>
              <p className="text-slate-800">{m.body}</p>
            </div>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (msg.trim()) sendMsg.mutate();
          }}
        >
          <Input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Send a message or clarification…" className="flex-1" />
          <Button type="submit" loading={sendMsg.isPending}>Send</Button>
        </form>
      </Card>
      </div>
    </div>
  );
}
