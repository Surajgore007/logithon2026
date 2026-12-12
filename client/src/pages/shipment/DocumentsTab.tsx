import { useState } from 'react';
import { Check, Download, History, Lock, Upload, Users, X } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { api, download, errorMessage } from '@/lib/api';
import { opt, roleLabel } from '@/lib/meta';
import { fmtBytes, timeAgo } from '@/lib/format';
import type { DocumentRow, ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, Select, Spinner, StatusBadge } from '@/components/ui';

export function DocumentsTab({ data, reload }: { data: ShipmentDetail; reload: () => void }) {
  const { org } = useAuth();
  const sid = data.shipment.id;
  const { data: docs, loading, reload: reloadDocs } = useApi<DocumentRow[]>(`/shipments/${sid}/documents`, { live: (e) => e.shipmentId === sid && e.type.startsWith('document') });
  const [upload, setUpload] = useState<{ type?: string; replaces?: DocumentRow } | null>(null);
  const [versions, setVersions] = useState<DocumentRow | null>(null);
  const [reject, setReject] = useState<DocumentRow | null>(null);
  const refresh = () => {
    reloadDocs();
    reload();
  };
  const review = async (d: DocumentRow, status: 'approved' | 'rejected', note?: string) => {
    await api(`/documents/${d.id}/review`, { body: { status, note } });
    refresh();
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <Card title="Required documents" className="h-fit" bodyClass="p-0">
        <ul className="divide-y divide-slate-100">
          {data.checklist.map((c) => {
            const responsible = c.responsible === 'exporter' ? data.access.isOwner : data.access.roles.includes(c.responsible);
            return (
              <li key={c.type} className="flex items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0">
                  <div className="text-sm">{c.label}</div>
                  <div className="text-xs text-slate-400">{roleLabel(c.responsible)}</div>
                </div>
                {c.status === 'missing' && responsible ? (
                  <Button size="sm" variant="secondary" icon={<Upload className="size-3.5" />} onClick={() => setUpload({ type: c.type })}>Upload</Button>
                ) : (
                  <StatusBadge status={c.status} />
                )}
              </li>
            );
          })}
        </ul>
      </Card>
      <Card title="Shared documents" action={data.access.canWrite && <Button size="sm" icon={<Upload className="size-3.5" />} onClick={() => setUpload({})}>Upload</Button>} bodyClass="p-0">
        {loading && !docs ? (
          <Spinner />
        ) : docs?.length ? (
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead><tr><th>Document</th><th>Shared by</th><th>Access</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <div className="font-medium">{d.title} {d.version > 1 && <Badge>v{d.version}</Badge>}</div>
                      <div className="text-xs text-slate-400">{d.type_label} · {d.file_name} · {fmtBytes(d.size)}</div>
                      {d.review_note && <div className="mt-1 text-xs text-rose-700">“{d.review_note}”</div>}
                    </td>
                    <td className="text-xs">
                      <div>{d.uploader_name}</div>
                      <div className="text-slate-400">{timeAgo(d.created_at)}{d.source !== 'ui' && ` · via ${d.source}`}</div>
                    </td>
                    <td className="text-xs">
                      {d.visibility === 'all_parties' ? (
                        <span className="inline-flex items-center gap-1 text-slate-500"><Users className="size-3" /> All parties</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-700" title={d.shared_with.map((s) => s.name).join(', ')}>
                          <Lock className="size-3" /> {d.shared_with.length ? d.shared_with.map((s) => s.name).join(', ') : 'Exporter only'}
                        </span>
                      )}
                    </td>
                    <td><StatusBadge status={d.status} /></td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" title="Download" onClick={() => download(`/documents/${d.id}/download`, d.file_name)}><Download className="size-3.5" /></Button>
                        {d.version > 1 && <Button size="sm" variant="ghost" title="Version history" onClick={() => setVersions(d)}><History className="size-3.5" /></Button>}
                        {(d.uploaded_by_org === org?.id || data.access.isOwner) && (
                          <Button size="sm" variant="ghost" title="Upload new version" onClick={() => setUpload({ type: d.doc_type, replaces: d })}><Upload className="size-3.5" /></Button>
                        )}
                        {data.access.isOwner && d.uploaded_by_org !== org?.id && d.status === 'shared' && (
                          <>
                            <Button size="sm" variant="success" title="Approve" onClick={() => review(d, 'approved')}><Check className="size-3.5" /></Button>
                            <Button size="sm" variant="ghost" title="Reject" onClick={() => setReject(d)}><X className="size-3.5 text-rose-600" /></Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="No documents shared yet" />
        )}
      </Card>
      {upload && <UploadModal data={data} initialType={upload.type} replaces={upload.replaces} onClose={() => setUpload(null)} onDone={() => { setUpload(null); refresh(); }} />}
      {versions && <VersionsModal doc={versions} onClose={() => setVersions(null)} />}
      {reject && <RejectModal onClose={() => setReject(null)} onSubmit={async (note) => { await review(reject, 'rejected', note); setReject(null); }} />}
    </div>
  );
}

function UploadModal({ data, initialType, replaces, onClose, onDone }: { data: ShipmentDetail; initialType?: string; replaces?: DocumentRow; onClose: () => void; onDone: () => void }) {
  const { org } = useAuth();
  const [file, setFile] = useState<File | null>(null);
  const [docType, setDocType] = useState(initialType ?? 'commercial_invoice');
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<'all_parties' | 'restricted'>(replaces?.visibility ?? 'all_parties');
  const [shareWith, setShareWith] = useState<string[]>(replaces?.shared_with.map((s) => s.org_id) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const others = data.parties.filter((p, i, arr) => p.org_id !== org?.id && p.org_id !== data.shipment.exporter_org_id && arr.findIndex((x) => x.org_id === p.org_id) === i);

  const submit = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('file', file);
    form.append('doc_type', docType);
    if (title) form.append('title', title);
    form.append('visibility', visibility);
    form.append('share_with', JSON.stringify(shareWith));
    if (replaces) form.append('replaces_id', replaces.id);
    try {
      await api(`/shipments/${data.shipment.id}/documents`, { form });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={replaces ? `New version of ${replaces.title}` : 'Share a document'} footer={<Button loading={busy} disabled={!file} onClick={submit}>Upload & share</Button>}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 p-6 text-center hover:border-brand-400">
          <Upload className="mb-1 size-6 text-slate-400" />
          <span className="text-sm text-slate-600">{file ? file.name : 'Choose a file (PDF, image, Office, CSV, XML…)'}</span>
          <input type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Document type"><Select options={opt.docTypes} value={docType} disabled={!!replaces} onChange={(e) => setDocType(e.target.value)} /></Field>
          <Field label="Title (optional)"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        </div>
        <Field label="Who can see it">
          <Select
            options={[
              { value: 'all_parties', label: 'Everyone on this shipment' },
              { value: 'restricted', label: 'Only the exporter and selected partners' },
            ]}
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as 'all_parties' | 'restricted')}
          />
        </Field>
        {visibility === 'restricted' && (
          <div className="space-y-1 rounded-lg bg-slate-50 p-3">
            {others.length ? (
              others.map((p) => (
                <label key={p.org_id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={shareWith.includes(p.org_id)} onChange={(e) => setShareWith((s) => (e.target.checked ? [...s, p.org_id] : s.filter((x) => x !== p.org_id)))} />
                  {p.name} <span className="text-xs text-slate-400">{roleLabel(p.role)}</span>
                </label>
              ))
            ) : (
              <span className="text-xs text-slate-500">No other partners - only the exporter will see it.</span>
            )}
          </div>
        )}
        <p className="text-xs text-slate-400">A SHA-256 fingerprint is recorded so every party can verify they hold the same file.</p>
      </div>
    </Modal>
  );
}

function VersionsModal({ doc, onClose }: { doc: DocumentRow; onClose: () => void }) {
  const { data } = useApi<DocumentRow[]>(`/documents/${doc.id}/versions`);
  return (
    <Modal open onClose={onClose} title={`Versions · ${doc.type_label}`}>
      {!data ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.map((v) => (
            <li key={v.id} className="flex items-center justify-between py-2 text-sm">
              <div>
                <div>v{v.version} · {v.file_name}</div>
                <div className="text-xs text-slate-400">{v.uploader_name} · {timeAgo(v.created_at)} · sha256 {v.sha256.slice(0, 12)}…</div>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={v.status} />
                <Button size="sm" variant="ghost" onClick={() => download(`/documents/${v.id}/download`, v.file_name)}><Download className="size-3.5" /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function RejectModal({ onClose, onSubmit }: { onClose: () => void; onSubmit: (note: string) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      open
      onClose={onClose}
      title="Reject document"
      footer={<Button variant="danger" disabled={!note} onClick={() => onSubmit(note).catch((e) => setError(errorMessage(e)))}>Reject & notify</Button>}
    >
      <ErrorBox error={error} />
      <Field label="What needs to change?"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Consignee address is wrong" /></Field>
    </Modal>
  );
}
