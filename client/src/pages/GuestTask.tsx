import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, Boxes, Check, Play, ThumbsUp, Upload } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { opt, portLabel } from '@/lib/meta';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { Button, Card, ErrorBox, Field, Input, KeyValue, Select, Spinner, StatusBadge } from '@/components/ui';

interface GuestView {
  actingAs: string;
  expiresAt: string;
  task: { id: string; title: string; description: string | null; status: string; priority: string; due_at: string | null; blocked_reason: string | null };
  shipment: Record<string, string | number | null>;
  milestone: { code: string; label: string; status: string; planned_at: string | null; actual_at: string | null; location: string | null } | null;
  documents: { id: string; doc_type: string; title: string; file_name: string; created_at: string }[];
}

/** Mobile-friendly page for partners using a secure link: no login, scoped to one task. */
export function GuestTaskPage() {
  const { token } = useParams();
  const [data, setData] = useState<GuestView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [location, setLocation] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [docType, setDocType] = useState('lorry_receipt');
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<GuestView>(`/guest/${token}`, { anonymous: true }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [token]);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setDone(msg);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const setStatus = (status: string, extra: Record<string, unknown> = {}) =>
    act(() => api(`/guest/${token}/task`, { anonymous: true, body: { status, note: note || null, ...extra } }), `Task marked ${status.replace('_', ' ')}`);

  if (!data && !error) return <Spinner />;
  const s = data?.shipment;

  return (
    <div className="mx-auto max-w-xl p-4">
      <div className="mb-4 flex items-center gap-2 text-brand-800">
        <Boxes className="size-5" /> <span className="font-bold">LogiConnect</span>
        <span className="text-xs text-slate-400">secure task link</span>
      </div>
      <ErrorBox error={error} />
      {done && <div className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">✓ {done}. The exporter has been notified.</div>}
      {data && s && (
        <div className="space-y-4">
          <Card>
            <div className="text-xs text-slate-500">Acting for <b>{data.actingAs}</b> · link valid until {fmtDate(data.expiresAt)}</div>
            <h1 className="mt-1 text-lg font-semibold">{data.task.title}</h1>
            {data.task.description && <p className="mt-1 text-sm text-slate-600">{data.task.description}</p>}
            <div className="mt-2 flex items-center gap-2 text-sm">
              <StatusBadge status={data.task.status} />
              {data.task.due_at && <span className="text-slate-500">Due {fmtDateTime(data.task.due_at)}</span>}
            </div>
            {data.task.blocked_reason && <p className="mt-2 text-sm text-rose-700">Blocked: {data.task.blocked_reason}</p>}
          </Card>

          <Card title={`Shipment ${s.ref}`}>
            <KeyValue
              items={[
                ['Exporter', s.exporter_name],
                ['Exporter phone', s.exporter_phone],
                ['Cargo', s.commodity],
                ['From', `${s.origin_city ?? '—'} (${portLabel(s.origin_port as string)})`],
                ['To', s.destination_country],
                ['Equipment', s.container_type ? `${s.container_count ?? 1} × ${s.container_type}` : '—'],
                ['Weight', s.gross_weight_kg ? `${s.gross_weight_kg} kg` : '—'],
                ['Packages', s.packages],
                ['Cargo ready', fmtDate(s.ready_date as string)],
              ]}
            />
          </Card>

          {!['completed', 'cancelled'].includes(data.task.status) && (
            <Card title="Update status">
              <div className="space-y-3">
                <Field label="Note (optional)"><Input placeholder="e.g. Truck MH-04-AB-1234 dispatched" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
                <div className="grid grid-cols-2 gap-2">
                  {data.task.status === 'assigned' && <Button loading={busy} icon={<ThumbsUp className="size-4" />} onClick={() => setStatus('acknowledged')}>Acknowledge</Button>}
                  {data.task.status !== 'in_progress' && <Button variant="secondary" loading={busy} icon={<Play className="size-4" />} onClick={() => setStatus('in_progress')}>Started</Button>}
                  <Button variant="success" loading={busy} icon={<Check className="size-4" />} onClick={() => setStatus('completed')}>Completed</Button>
                </div>
                <div className="flex gap-2">
                  <Input placeholder="Problem? Describe it" value={blockReason} onChange={(e) => setBlockReason(e.target.value)} />
                  <Button variant="danger" disabled={!blockReason} icon={<AlertTriangle className="size-4" />} onClick={() => setStatus('blocked', { blocked_reason: blockReason })}>Report</Button>
                </div>
              </div>
            </Card>
          )}

          {data.milestone && data.milestone.status !== 'done' && (
            <Card title={`Milestone: ${data.milestone.label}`}>
              <div className="space-y-3">
                <div className="text-xs text-slate-500">Planned {fmtDateTime(data.milestone.planned_at)} · <StatusBadge status={data.milestone.status} /></div>
                <Field label="Location"><Input placeholder="e.g. JNPT CFS" value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
                <Button
                  variant="success"
                  className="w-full"
                  loading={busy}
                  onClick={() => act(() => api(`/guest/${token}/milestone`, { anonymous: true, body: { status: 'done', location: location || null, note: note || null } }), `${data.milestone!.label} recorded`)}
                >
                  Mark “{data.milestone.label}” done now
                </Button>
              </div>
            </Card>
          )}

          <Card title="Upload a document">
            <div className="space-y-3">
              <Field label="Type"><Select options={opt.docTypes} value={docType} onChange={(e) => setDocType(e.target.value)} /></Field>
              <input type="file" accept="image/*,.pdf" capture="environment" className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <Button
                className="w-full"
                icon={<Upload className="size-4" />}
                disabled={!file}
                loading={busy}
                onClick={() => {
                  const form = new FormData();
                  form.append('file', file!);
                  form.append('doc_type', docType);
                  return act(() => api(`/guest/${token}/documents`, { anonymous: true, form }), 'Document uploaded');
                }}
              >
                Upload
              </Button>
              {data.documents.length > 0 && (
                <ul className="text-xs text-slate-500">
                  {data.documents.map((d) => <li key={d.id}>✓ {d.title} ({d.file_name})</li>)}
                </ul>
              )}
            </div>
          </Card>
          <p className="text-center text-xs text-slate-400">Do not forward this link. Every update is recorded with your organisation's name.</p>
        </div>
      )}
    </div>
  );
}
