import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Circle, FileText, Ship } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { fmtDate, fmtDateTime, timeAgo } from '@/lib/format';
import { modeLabel } from '@/components/shipment';
import { CargoSyncMark, Notice, Spinner } from '@/components/ui';

export interface ImporterView {
  importerName: string | null;
  shipment: { ref: string; status: string; mode: string | null; originCountry: string | null; destCountry: string | null; loadingPort: string | null; destPort: string | null; incoterm: string | null; goodsDescription?: string | null; packages?: number | null; packageType?: string | null; grossWeightKg?: number | null };
  stage: 'preparing' | 'at_origin' | 'cleared_for_export' | 'in_transit' | 'arrived' | 'delivered';
  lastUpdate: { at: string | null; label: string; source: string } | null;
  milestones: { at: string | null; label: string; stage: string; source: string; location?: string | null }[] | null;
  schedule: { carrierName: string | null; vesselName: string | null; voyageNo: string | null; flightNo: string | null; portOfLoading: string | null; portOfDischarge: string | null; etd: string | null; eta: string | null; updatedAt: string; source: string } | null;
  exceptions: { kind: string; status: string; since: string; source: string }[] | null;
  documents: { title: string; version: number; superseded: boolean }[] | null;
  partners: { role: string; name: string }[] | null;
  notice: string;
  generatedAt: string;
}

const STAGES: { id: ImporterView['stage']; label: string }[] = [
  { id: 'preparing', label: 'Preparing' },
  { id: 'at_origin', label: 'Cargo at origin' },
  { id: 'cleared_for_export', label: 'Export cleared' },
  { id: 'in_transit', label: 'In transit' },
  { id: 'arrived', label: 'Arrived' },
  { id: 'delivered', label: 'Delivered' },
];

/** The read-only importer view. Used by the public /track page and by the exporter's preview. */
export function ImporterTracking({ v }: { v: ImporterView }) {
  const idx = STAGES.findIndex((s) => s.id === v.stage);
  const s = v.shipment;
  const from = s.loadingPort || s.originCountry || 'Origin';
  const to = s.destPort || s.destCountry || 'Destination';
  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <p className="text-xs tracking-wide text-slate-500 uppercase">Shipment {s.ref}{v.importerName ? ` · for ${v.importerName}` : ''}</p>
        <h1 className="mt-1 font-display text-xl font-semibold text-[#0b1324]">
          {from} <span className="text-slate-400">→</span> {to}
        </h1>
        <p className="mt-0.5 text-sm text-slate-600">{[modeLabel(s.mode), s.incoterm].filter(Boolean).join(' · ') || 'Mode not set'}</p>
        <ol className="mt-5 grid grid-cols-3 gap-y-3 sm:grid-cols-6" aria-label="Shipment progress">
          {STAGES.map((st, i) => (
            <li key={st.id} className="flex flex-col items-center text-center">
              {i <= idx ? <CheckCircle2 className={`size-6 ${i === idx ? 'text-emerald-600' : 'text-emerald-400'}`} aria-hidden /> : <Circle className="size-6 text-slate-300" aria-hidden />}
              <span className={`mt-1 text-xs ${i === idx ? 'font-semibold text-[#0b1324]' : i < idx ? 'text-slate-600' : 'text-slate-400'}`}>{st.label}</span>
              {i === idx && <span className="sr-only">(current stage)</span>}
            </li>
          ))}
        </ol>
        {v.lastUpdate && (
          <p className="mt-4 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
            Latest: <b>{v.lastUpdate.label}</b> {v.lastUpdate.at ? `· ${timeAgo(v.lastUpdate.at)}` : ''} <span className="text-xs text-slate-500">({v.lastUpdate.source})</span>
          </p>
        )}
      </section>

      {v.exceptions && v.exceptions.length > 0 && (
        <Notice tone="warning" title="Open issues">
          <ul className="space-y-0.5">
            {v.exceptions.map((e, i) => <li key={i} className="capitalize">{e.kind} – since {fmtDate(e.since)} <span className="text-xs normal-case">({e.source})</span></li>)}
          </ul>
        </Notice>
      )}

      {v.schedule && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#0b1324]"><Ship className="size-4" aria-hidden /> Schedule</h2>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {([
              ['Carrier', v.schedule.carrierName],
              [s.mode === 'air' ? 'Flight' : 'Vessel / voyage', s.mode === 'air' ? v.schedule.flightNo : [v.schedule.vesselName, v.schedule.voyageNo].filter(Boolean).join(' / ') || null],
              ['Estimated departure', v.schedule.etd ? fmtDate(v.schedule.etd) : null],
              ['Estimated arrival', v.schedule.eta ? fmtDate(v.schedule.eta) : null],
            ] as [string, string | null][]).map(([k, val]) => (
              <div key={k}>
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className="font-medium text-slate-900">{val || '—'}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-slate-500">{v.schedule.source} · updated {fmtDateTime(v.schedule.updatedAt)}. Estimates can change.</p>
        </section>
      )}

      {s.goodsDescription !== undefined && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 text-sm">
          <h2 className="mb-2 text-sm font-semibold text-[#0b1324]">Cargo</h2>
          <p className="text-slate-800">{s.goodsDescription || '—'}</p>
          <p className="text-xs text-slate-500">{s.packages ?? '—'} {s.packageType ?? 'packages'}{s.grossWeightKg != null ? ` · ${s.grossWeightKg} kg gross` : ''}</p>
        </section>
      )}

      {v.milestones && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="mb-3 text-sm font-semibold text-[#0b1324]">Milestones</h2>
          {v.milestones.length === 0 ? (
            <p className="text-sm text-slate-600">No milestones reported yet.</p>
          ) : (
            <ol className="space-y-3">
              {v.milestones.map((m, i) => (
                <li key={i} className="border-l-2 border-slate-200 pl-3">
                  <p className="text-sm font-medium text-slate-900">{m.label}{m.location ? ` – ${m.location}` : ''}</p>
                  <p className="text-xs text-slate-500">{m.at ? fmtDateTime(m.at) : 'Date not reported'} · {m.source}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {v.documents && v.documents.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="mb-2 text-sm font-semibold text-[#0b1324]">Documents prepared</h2>
          <ul className="space-y-1 text-sm">
            {v.documents.map((d, i) => <li key={i} className="flex items-center gap-2 text-slate-700"><FileText className="size-4 text-slate-400" aria-hidden /> {d.title} (v{d.version}){d.superseded ? ' – replaced by a newer version' : ''}</li>)}
          </ul>
          <p className="mt-2 text-xs text-slate-500">Ask the exporter for copies; documents cannot be downloaded from this page.</p>
        </section>
      )}

      {v.partners && v.partners.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="mb-2 text-sm font-semibold text-[#0b1324]">Logistics partners</h2>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {v.partners.map((p, i) => <li key={i}><span className="text-slate-500">{p.role}:</span> {p.name}</li>)}
          </ul>
        </section>
      )}

      <p className="flex items-start gap-2 text-xs text-slate-500"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {v.notice}</p>
    </div>
  );
}

function takeToken() {
  const h = window.location.hash.replace(/^#/, '').trim();
  if (h) {
    sessionStorage.setItem('track-token', h);
    window.history.replaceState(null, '', '/track');
    return h;
  }
  return sessionStorage.getItem('track-token');
}

export function TrackPage() {
  const [token] = useState(takeToken);
  useEffect(() => {
    document.title = 'Shipment tracking · CargoSync';
  }, []);
  const q = useQuery({
    queryKey: ['track', token],
    queryFn: () => api<ImporterView>('/track/open', { method: 'POST', anonymous: true, body: { token } }),
    enabled: !!token,
    retry: false,
    refetchInterval: 60_000,
  });
  return (
    <div className="min-h-full bg-[#faf9f6]">
      <header className="border-b border-slate-800 bg-[#0b1324] text-white">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <CargoSyncMark size="sm" dark />
          <span className="text-xs text-slate-300">Read-only shipment tracking</span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">
        {!token && <Notice tone="warning" title="No tracking link">Open the complete link the exporter sent you.</Notice>}
        {token && q.isLoading && <Spinner label="Loading shipment…" />}
        {q.isError && <Notice tone="danger" title="Tracking unavailable">{errorMessage(q.error)}</Notice>}
        {q.data && <ImporterTracking v={q.data} />}
      </main>
    </div>
  );
}
