import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TRACKING_SHARE_OPTIONS } from '@softlink/shared';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, Field, Input, Modal, Notice, Select, Spinner, useToast } from '@/components/ui';
import { ImporterTracking, type ImporterView } from '../track/TrackPage';

type Share = Record<(typeof TRACKING_SHARE_OPTIONS)[number]['id'], boolean>;
interface Link { id: string; importerName: string | null; share: Share; documentIds: string[]; expiresAt: string; revokedAt: string | null; lastViewedAt: string | null; viewCount: number; createdAt: string; state: 'active' | 'expired' | 'revoked' }

const defaults = () => Object.fromEntries(TRACKING_SHARE_OPTIONS.map((o) => [o.id, o.default])) as Share;

export function TrackingSection({ detail }: { detail: ShipmentDetail }) {
  const shipmentId = detail.shipment.id;
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['tracking', shipmentId], queryFn: () => api<{ link: Link | null }>(`/cr/shipments/${shipmentId}/tracking`) });
  const link = q.data?.link;
  const live = link?.state === 'active';
  const [share, setShare] = useState<Share>(defaults);
  const [docIds, setDocIds] = useState<string[]>([]);
  const [importerName, setImporterName] = useState('');
  const [days, setDays] = useState('60');
  const [url, setUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (link && live) {
      setShare({ ...defaults(), ...link.share });
      setDocIds(link.documentIds);
      setImporterName(link.importerName ?? '');
    }
  }, [link, live]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['tracking', shipmentId] });
    void qc.invalidateQueries({ queryKey: ['tracking-preview', shipmentId] });
  };
  const body = () => ({ share, documentIds: share.documents ? docIds : [], importerName: importerName.trim() || null, expiresInDays: Number(days) });
  const create = useMutation({
    mutationFn: () => api<{ trackingUrl: string }>(`/cr/shipments/${shipmentId}/tracking`, { method: 'POST', body: body() }),
    onSuccess: (r) => {
      setUrl(r.trackingUrl);
      setEditing(false);
      toast.success(link ? 'New tracking link created – the old one no longer works' : 'Tracking link created');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const save = useMutation({
    mutationFn: () => api(`/cr/shipments/${shipmentId}/tracking`, { method: 'PATCH', body: body() }),
    onSuccess: () => {
      setEditing(false);
      toast.success('Importer view updated');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const revoke = useMutation({
    mutationFn: () => api(`/cr/shipments/${shipmentId}/tracking/revoke`, { method: 'POST' }),
    onSuccess: () => {
      setUrl(null);
      toast.success('Importer tracking disabled');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const pv = useQuery({ queryKey: ['tracking-preview', shipmentId], queryFn: () => api<ImporterView>(`/cr/shipments/${shipmentId}/tracking/preview`), enabled: preview });

  const docs = detail.documents.filter((d) => d.status !== 'superseded');
  const showForm = !live || editing;

  return (
    <Card
      id="importer-tracking"
      title={<span className="flex items-center gap-2">Importer tracking {live ? <Badge tone="success" dot>Active</Badge> : link ? <Badge>{link.state === 'expired' ? 'Expired' : 'Disabled'}</Badge> : <Badge>Off</Badge>}</span>}
      actions={live ? (
        <>
          <Button size="sm" variant="secondary" onClick={() => setPreview(true)}>Preview</Button>
          {!editing && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Change what is shared</Button>}
        </>
      ) : null}
    >
      {q.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
      {q.isError && <Notice tone="danger">{errorMessage(q.error)}</Notice>}
      {detail.shipment.status === 'draft' ? (
        <p className="text-sm text-slate-600">Create the shipment to share read-only tracking with your buyer.</p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">Give your overseas buyer a read-only page showing progress. They need no account; commercial values and partner contact details are never shown, and you decide what else is visible.</p>
          {live && link && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
              {link.importerName && <p><b className="text-slate-800">{link.importerName}</b></p>}
              <p>Created {fmtDateTime(link.createdAt)} · valid until {fmtDateTime(link.expiresAt)} · opened {link.viewCount} time{link.viewCount === 1 ? '' : 's'}{link.lastViewedAt ? `, last ${fmtDateTime(link.lastViewedAt)}` : ''}</p>
              <p className="mt-1">The link itself is shown only once when created. If you lost it, create a new one (the old one stops working).</p>
            </div>
          )}
          {url && (
            <Notice tone="info" title="Send this link to your buyer">
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 truncate rounded bg-white px-2 py-1 text-xs">{url}</code>
                <Button size="sm" onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success('Link copied'))}>Copy link</Button>
              </div>
            </Notice>
          )}
          {showForm && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (live) save.mutate(); else create.mutate(); }}>
              <fieldset>
                <legend className="mb-1 text-sm font-medium text-slate-800">The buyer can see</legend>
                <div className="space-y-1">
                  {TRACKING_SHARE_OPTIONS.map((o) => (
                    <label key={o.id} className="flex items-start gap-2 text-sm text-slate-700">
                      <input type="checkbox" className="mt-1" checked={share[o.id]} onChange={(e) => setShare((v) => ({ ...v, [o.id]: e.target.checked }))} /> {o.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {share.documents && (
                <fieldset className="rounded-md border border-slate-200 p-3">
                  <legend className="px-1 text-xs font-medium text-slate-600">Documents to list by name</legend>
                  {docs.length === 0 ? <p className="text-xs text-slate-500">No documents yet.</p> : docs.map((d) => (
                    <label key={d.id} className="flex items-center gap-2 text-sm text-slate-700">
                      <input type="checkbox" checked={docIds.includes(d.id)} onChange={(e) => setDocIds((v) => (e.target.checked ? [...v, d.id] : v.filter((x) => x !== d.id)))} /> {d.title} <span className="text-xs text-slate-400">v{d.version}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Buyer name (optional)">{(id) => <Input id={id} value={importerName} onChange={(e) => setImporterName(e.target.value)} placeholder="Shown on their page" />}</Field>
                {!live && (
                  <Field label="Link valid for">
                    {(id) => (
                      <Select id={id} value={days} onChange={(e) => setDays(e.target.value)}>
                        {['14', '30', '60', '90', '180'].map((d) => <option key={d} value={d}>{d} days</option>)}
                      </Select>
                    )}
                  </Field>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" loading={create.isPending || save.isPending}>{live ? 'Save' : link ? 'Create a new link' : 'Turn on importer tracking'}</Button>
                {editing && <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
              </div>
            </form>
          )}
          {live && !editing && (
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
              <Button size="sm" variant="secondary" loading={create.isPending} onClick={() => window.confirm('Create a new link? The current link stops working.') && create.mutate()}>New link</Button>
              <Button size="sm" variant="ghost" loading={revoke.isPending} onClick={() => window.confirm('Disable importer tracking? The buyer will no longer be able to open the page.') && revoke.mutate()}>Disable</Button>
            </div>
          )}
        </div>
      )}
      {preview && (
        <Modal open wide title="What your buyer sees" onClose={() => setPreview(false)}>
          <div className="max-h-[70vh] overflow-y-auto bg-[#faf9f6] p-1">
            {pv.isLoading && <Spinner />}
            {pv.isError && <Notice tone="danger">{errorMessage(pv.error)}</Notice>}
            {pv.data && <ImporterTracking v={pv.data} />}
          </div>
        </Modal>
      )}
    </Card>
  );
}
