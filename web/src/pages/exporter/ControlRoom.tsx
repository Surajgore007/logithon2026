import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, AlertCircle, FileCheck2, Layers, Pencil, Sparkles, Truck, Warehouse } from 'lucide-react';
import { CR_FIELD_LABELS } from '@softlink/shared';
import { api, errorMessage } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { fmtDateTime } from '@/lib/format';
import type { ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, ErrorState, Modal, Notice, Spinner, StatusDot, useToast } from '@/components/ui';
import { CustomsProgress, DocumentsPanel, milestoneTone, modeLabel, RequestsPanel, ShipmentFacts, Timeline } from '@/components/shipment';
import { BrokerSection } from './BrokerSection';
import { TrustPanel } from '@/components/custody';
import { TransportSection } from './TransportSection';
import { WarehouseSection } from './WarehouseSection';
import { ForwarderSection } from './ForwarderSection';
import { ConversationsSection } from './ConversationsSection';
import { TrackingSection } from './TrackingSection';
import { ShipmentIntegrations } from './IntegrationsPage';

const STATUS: Record<string, ['neutral' | 'info' | 'success', string]> = { draft: ['neutral', 'Draft'], active: ['info', 'Active'], completed: ['success', 'Completed'] };
const TAB_TARGETS: Record<string, string> = {
  documents: 'documents',
  plan: 'customs',
  tasks: 'activity',
  queries: 'requests',
  info: 'conversations',
  handovers: 'transport',
  partners: 'broker',
  exceptions: 'activity',
  promises: 'trust',
};

export function ControlRoom() {
  const { id } = useParams();
  const location = useLocation();
  const focusedLocation = useRef<string | null>(null);
  const q = useQuery({ queryKey: ['shipment', id], queryFn: () => api<ShipmentDetail>(`/cr/shipments/${id}`), refetchInterval: LIVE_MS });
  // Every hook runs before the early returns below, in the same order on every render.
  const trQ = useQuery({ queryKey: ['transport-cr', id], queryFn: () => api<{ active: { assignment: { status: string; businessName: string } } | null }>(`/cr/shipments/${id}/transport`), refetchInterval: LIVE_MS });
  const whQ = useQuery({ queryKey: ['warehouse-cr', id], queryFn: () => api<{ active: { assignment: { status: string; facilityName: string } } | null }>(`/cr/shipments/${id}/warehouse`), refetchInterval: LIVE_MS });
  useEffect(() => {
    if (!q.data) return;
    const tab = new URLSearchParams(location.search).get('tab');
    let targetId = location.hash.slice(1);
    try {
      targetId = decodeURIComponent(targetId);
    } catch {
      return;
    }
    targetId ||= tab ? TAB_TARGETS[tab] ?? '' : '';
    if (!targetId) return;
    const locationKey = `${location.key}:${location.pathname}:${location.search}:${location.hash}`;
    if (focusedLocation.current === locationKey) return;

    let attempts = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let focusedTarget: HTMLElement | null = null;
    let previousTabIndex: string | null = null;
    const focusTarget = () => {
      const target = document.getElementById(targetId);
      if (!target && attempts++ < 20) {
        timeout = setTimeout(focusTarget, 100);
        return;
      }
      if (!target) {
        focusedLocation.current = locationKey;
        return;
      }

      focusedLocation.current = locationKey;
      focusedTarget = target;
      previousTabIndex = target.getAttribute('tabindex');
      target.setAttribute('tabindex', '-1');
      target.classList.add('notification-target');
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
      timeout = setTimeout(() => {
        target.classList.remove('notification-target');
        if (previousTabIndex === null) target.removeAttribute('tabindex');
        else target.setAttribute('tabindex', previousTabIndex);
        focusedTarget = null;
      }, 2200);
    };

    const frame = requestAnimationFrame(focusTarget);
    return () => {
      cancelAnimationFrame(frame);
      if (timeout) clearTimeout(timeout);
      if (focusedTarget) {
        focusedTarget.classList.remove('notification-target');
        if (previousTabIndex === null) focusedTarget.removeAttribute('tabindex');
        else focusedTarget.setAttribute('tabindex', previousTabIndex);
      }
    };
  }, [location.hash, location.key, location.pathname, location.search, q.data]);

  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const d = q.data!;
  const s = d.shipment;
  const st = STATUS[s.status] ?? ['neutral', s.status];
  const leo = d.milestones.find((m) => m.type === 'leo');
  const sb = d.milestones.find((m) => m.type === 'sb_filing');
  const trStatus = trQ.data?.active?.assignment.status;
  const whStatus = whQ.data?.active?.assignment.status;
  const brState = d.broker?.invitation?.state;

  const journey = [
    { label: 'Exporter', sub: s.status === 'draft' ? 'Draft' : 'Active', icon: Layers, tone: (s.status === 'active' || s.status === 'completed' ? 'success' : 'neutral') as 'success' | 'neutral' | 'info' | 'warning' | 'danger' },
    { label: 'Transporter', sub: trQ.data?.active ? `${trQ.data.active.assignment.businessName} · ${trStatus}` : 'Not assigned', icon: Truck, tone: (trStatus === 'completed' || trStatus === 'accepted' ? 'success' : trStatus === 'rejected' ? 'danger' : trStatus ? 'info' : 'neutral') as 'success' | 'neutral' | 'info' | 'warning' | 'danger' },
    { label: 'Warehouse / CFS', sub: whQ.data?.active ? `${whQ.data.active.assignment.facilityName} · ${whStatus}` : 'Not assigned', icon: Warehouse, tone: (whStatus === 'completed' || whStatus === 'accepted' ? 'success' : whStatus === 'rejected' ? 'danger' : whStatus ? 'info' : 'neutral') as 'success' | 'neutral' | 'info' | 'warning' | 'danger' },
    { label: 'Customs Broker', sub: d.broker ? `${d.broker.businessName} · ${brState ?? 'assigned'}` : 'Not assigned', icon: FileCheck2, tone: (leo?.status === 'issued' ? 'success' : brState === 'accepted' ? 'info' : d.broker ? 'warning' : 'neutral') as 'success' | 'neutral' | 'info' | 'warning' | 'danger' },
  ];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#12314f]/20 bg-[#0a1e32] p-5 text-[#fbf9f3] shadow-[0_16px_40px_-16px_rgba(10,30,50,0.45)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs text-[#f4f1e9]/65">
              <Link to="/shipments" className="underline hover:text-white">Shipments</Link> / <span className="font-mono text-[#b58c46]">{s.ref}</span>
            </p>
            <h1 className="mt-1.5 flex flex-wrap items-center gap-2.5 font-display text-2xl font-normal tracking-tight text-[#fbf9f3] sm:text-3xl">
              <span className="font-mono">{s.ref}</span>
              <Badge tone={st[0]} dot>{st[1]}</Badge>
            </h1>
            <p className="mt-1.5 text-sm text-[#f4f1e9]/80">
              {s.goodsDescription ?? 'No goods description yet'}
              {s.mode && ` · ${modeLabel(s.mode)}`}
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#f4f1e9]/55">Last updated {fmtDateTime(s.updatedAt)}{q.isFetching && ' · syncing…'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to={`/shipments/${s.id}/edit`}>
              <Button variant="onDark">
                <Pencil className="size-3.5" /> Edit details
              </Button>
            </Link>
            {s.status === 'draft' && <DraftActions detail={d} />}
            {s.status === 'active' && <CompleteAction detail={d} />}
          </div>
        </div>

        {/* Animated Brass Route Flow Line */}
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-[#f4f1e9]/12 bg-[#f4f1e9]/[0.04] px-4 py-3">
          <div className="min-w-0">
            <p className="mono-label text-[9px] text-[#f4f1e9]/55">Origin</p>
            <p className="truncate font-display text-base text-[#fbf9f3]">{s.originCountry ?? 'India'}{s.loadingPort ? ` · ${s.loadingPort}` : ''}</p>
          </div>
          <div className="relative mx-2 hidden h-6 flex-1 sm:block" aria-hidden>
            <svg viewBox="0 0 260 20" className="h-full w-full" preserveAspectRatio="none">
              <line x1="0" y1="10" x2="260" y2="10" stroke="rgba(244,241,233,0.18)" strokeWidth="1.5" />
              <line x1="0" y1="10" x2="260" y2="10" stroke="#b58c46" strokeWidth="1.8" strokeDasharray="5 5" className="dash-flow" />
            </svg>
          </div>
          <div className="min-w-0 text-right">
            <p className="mono-label text-[9px] text-[#f4f1e9]/55">Destination</p>
            <p className="truncate font-display text-base text-[#fbf9f3]">{s.destCountry ?? 'Not set'}{s.destPort ? ` · ${s.destPort}` : ''}</p>
          </div>
        </div>

        {/* Multi-partner journey strip */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          {journey.map((step) => {
            const Icon = step.icon;
            return (
              <div key={step.label} className="flex items-start gap-2.5 rounded-xl border border-[#f4f1e9]/12 bg-[#f4f1e9]/[0.05] px-3 py-2.5 transition-colors hover:border-[#b58c46]/50">
                <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-[#12314f] text-[#b58c46]">
                  <Icon className="size-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <StatusDot tone={step.tone} pulse={step.tone === 'info' || step.tone === 'warning'} />
                    <p className="text-xs font-semibold text-[#fbf9f3]">{step.label}</p>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[#f4f1e9]/65">{step.sub}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Summary: what is pending and where things stand. */}
      <Card title="Shipment summary">
        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase">Your actions</p>
            {d.actions.exporter.length === 0 ? (
              <p className="mt-1 text-sm text-slate-600">Nothing is waiting for you.</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {d.actions.exporter.map((a) => (
                  <li key={a.id}>
                    <a href={a.kind === 'request' ? '#requests' : '#documents'} className="text-sm text-amber-900 underline">
                      {a.text}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase">Customs Broker</p>
            <p className="mt-1 text-sm text-slate-700">
              {d.broker ? (
                <>
                  {d.broker.businessName} · {d.broker.invitation?.state === 'accepted' ? 'working on this shipment' : d.broker.invitation?.state === 'sent' ? 'invited, not yet opened' : d.broker.invitation?.state === 'not_sent' ? 'not yet invited' : `invitation ${d.broker.invitation?.state}`}
                </>
              ) : s.status === 'active' ? (
                <a href="#broker" className="underline">Assign your Customs Broker</a>
              ) : (
                'Create the shipment to assign a broker.'
              )}
            </p>
            {d.actions.broker.length > 0 && <p className="mt-1 text-xs text-slate-500">Waiting for the broker: {d.actions.broker.length} item{d.actions.broker.length > 1 ? 's' : ''}</p>}
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase">Customs (broker reported)</p>
            {s.status === 'draft' ? (
              <p className="mt-1 text-sm text-slate-600">Not started.</p>
            ) : (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {sb && <Badge tone={milestoneTone(sb.status)}>Shipping Bill: {sb.statusLabel}{sb.reference ? ` (${sb.reference})` : ''}</Badge>}
                {leo && <Badge tone={milestoneTone(leo.status)}>LEO: {leo.statusLabel}</Badge>}
              </div>
            )}
          </div>
        </div>
        {d.missing.beforeFiling.length > 0 && s.status !== 'draft' && (
          <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-600">
            Usually needed before customs filing and not yet entered: {d.missing.beforeFiling.map((k) => CR_FIELD_LABELS[k] ?? k).join(', ')}. Your broker will confirm what applies to this shipment.
          </p>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <ReadinessCard detail={d} />
          <Card title="Shipment information" actions={<Link to={`/shipments/${s.id}/edit`} className="text-xs underline">Edit</Link>}>
            <ShipmentFacts s={s} />
          </Card>
          <BrokerSection detail={d} />
        </div>
        <div className="space-y-5">
          <DocumentsPanel viewer="exporter" detail={d} />
          {s.status !== 'draft' && <CustomsProgress viewer="exporter" detail={d} />}
        </div>
      </div>
      {s.status !== 'draft' && <ConversationsSection shipmentId={s.id} />}
      {s.status !== 'draft' && <RequestsPanel viewer="exporter" detail={d} />}
      {s.status !== 'cancelled' && <TransportSection shipmentId={s.id} active={s.status === 'active' || s.status === 'completed'} dispatchPlace={s.dispatchPlace} />}
      {s.status !== 'cancelled' && <WarehouseSection shipmentId={s.id} active={s.status === 'active' || s.status === 'completed'} dispatchPlace={s.dispatchPlace} />}
      {s.status !== 'cancelled' && <ForwarderSection shipmentId={s.id} active={s.status === 'active' || s.status === 'completed'} />}
      {s.status !== 'draft' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <TrackingSection detail={d} />
          <ShipmentIntegrations shipmentId={s.id} active={s.status === 'active'} />
        </div>
      )}
      {s.status !== 'draft' && <TrustPanel shipmentId={s.id} ownDocs={d.documents.filter((x) => x.uploaderType === 'exporter' && x.status !== 'superseded')} />}
      {s.status !== 'draft' && <Timeline viewer="exporter" detail={d} />}
    </div>
  );
}

function ReadinessCard({ detail }: { detail: ShipmentDetail }) {
  const s = detail.shipment;
  const docs = detail.documents;
  const hasDoc = (type: string) => docs.some((d) => d.docType === type);
  const checks = [
    { label: 'Commercial invoice uploaded', ok: hasDoc('commercial_invoice') },
    { label: 'Packing list uploaded', ok: hasDoc('packing_list') },
    { label: 'Destination country entered', ok: !!s.destCountry },
    { label: 'Transport mode selected', ok: !!s.mode },
    { label: s.hsNeedsConfirmation ? 'HS code flagged for broker confirmation' : 'HS code entered', ok: !!s.hsCode || !!s.hsNeedsConfirmation },
    { label: 'Port / airport of loading entered', ok: !!s.loadingPort },
  ];
  const ready = checks.filter((c) => c.ok).length;
  const ai = useMutation({
    mutationFn: () =>
      api<{ ai: { status: string; summary: string; gaps: string[]; nextStep: string } | null; mode: string }>(
        `/cr/shipments/${s.id}/ai-readiness`,
        { method: 'POST' },
      ),
  });
  return (
    <Card
      title="Shipment readiness"
      actions={
        <div className="flex items-center gap-2">
          <Badge tone={ready === checks.length ? 'success' : 'warning'}>
            {ready} / {checks.length}
          </Badge>
          <Button variant="secondary" onClick={() => ai.mutate()} loading={ai.isPending}>
            <Sparkles className="size-3.5" /> AI check
          </Button>
        </div>
      }
    >
      <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-[#ece6d8]">
        <div className="h-full bg-[#99712f] transition-all" style={{ width: `${Math.round((ready / checks.length) * 100)}%` }} />
      </div>
      <ul className="space-y-1.5 text-sm">
        {checks.map((c) => (
          <li key={c.label} className="flex items-center gap-2">
            {c.ok ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600" /> : <AlertCircle className="size-4 shrink-0 text-amber-600" />}
            <span className={c.ok ? 'text-slate-700' : 'font-medium text-slate-900'}>{c.label}</span>
          </li>
        ))}
      </ul>
      {ai.data?.ai && (
        <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
          <p className="font-semibold text-slate-900">AI readiness summary ({ai.data.mode})</p>
          <p className="mt-1">{ai.data.ai.summary}</p>
          {ai.data.ai.gaps.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
              {ai.data.ai.gaps.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          )}
          <p className="mt-1.5 font-medium text-slate-900">Next: {ai.data.ai.nextStep}</p>
          <p className="mt-1 text-[11px] text-slate-500">AI suggestion only – does not verify customs compliance or guarantee clearance.</p>
        </div>
      )}
      {ai.isError && <p className="mt-2 text-xs text-red-700">{errorMessage(ai.error)}</p>}
      <p className="mt-3 text-[11px] text-slate-500">Reflects actual shipment fields and uploaded documents. Does not claim customs compliance.</p>
    </Card>
  );
}

function CompleteAction({ detail }: { detail: ShipmentDetail }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const sid = detail.shipment.id;
  const complete = useMutation({
    mutationFn: () => api(`/cr/shipments/${sid}/complete`, { method: 'POST', body: { note: note || null } }),
    onSuccess: () => {
      toast.success('Shipment marked completed');
      setOpen(false);
      for (const k of [['shipment', sid], ['shipments'], ['overview'], ['insights']]) void qc.invalidateQueries({ queryKey: k });
    },
  });
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Mark completed
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Mark this shipment completed?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Not yet
            </Button>
            <Button onClick={() => complete.mutate()} loading={complete.isPending}>
              Mark completed
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-700">
          This records that your part of the shipment is finished. It is refused while a broker request, transport issue or handover is still open, or a partner is still working on it. The history stays available.
        </p>
        <label className="mt-3 block text-xs font-medium text-slate-700" htmlFor="complete-note">
          Note (optional)
        </label>
        <textarea id="complete-note" className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        {complete.isError && <div className="mt-2"><Notice tone="danger">{errorMessage(complete.error)}</Notice></div>}
      </Modal>
    </>
  );
}

function DraftActions({ detail }: { detail: ShipmentDetail }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const sid = detail.shipment.id;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['shipment', sid] });
    void qc.invalidateQueries({ queryKey: ['shipments'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };
  const activate = useMutation({
    mutationFn: () => api(`/cr/shipments/${sid}/activate`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Shipment created. You can now assign your Customs Broker.');
      refresh();
    },
    onError: (e) => toast.error(e),
  });
  const discard = useMutation({
    mutationFn: () => api(`/cr/shipments/${sid}/discard`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Draft discarded');
      refresh();
      nav('/shipments');
    },
  });
  const missing = detail.missing.requiredToCreate;
  return (
    <>
      <Button variant="ghost" onClick={() => setConfirm(true)}>
        Discard draft
      </Button>
      <Button onClick={() => activate.mutate()} loading={activate.isPending} disabled={missing.length > 0} title={missing.length ? `Fill in: ${missing.map((k) => CR_FIELD_LABELS[k]).join(', ')}` : undefined}>
        Create shipment
      </Button>
      {missing.length > 0 && <p className="w-full text-right text-xs text-slate-500">To create it, fill in {missing.map((k) => CR_FIELD_LABELS[k]?.toLowerCase()).join(', ')}.</p>}
      <Modal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Discard this draft?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Keep draft
            </Button>
            <Button variant="danger" onClick={() => discard.mutate()} loading={discard.isPending}>
              Discard draft
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-700">The draft will no longer appear in your shipments. Nothing has been shared with anyone.</p>
        {discard.isError && <div className="mt-2"><Notice tone="danger">{errorMessage(discard.error)}</Notice></div>}
      </Modal>
    </>
  );
}
