import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, AlertCircle, Pencil, Sparkles } from 'lucide-react';
import { CR_FIELD_LABELS } from '@softlink/shared';
import { api, errorMessage } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { fmtDateTime } from '@/lib/format';
import type { ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, ErrorState, Modal, Notice, Spinner, useToast } from '@/components/ui';
import { CustomsProgress, DocumentsPanel, milestoneTone, modeLabel, RequestsPanel, ShipmentFacts, Timeline } from '@/components/shipment';
import { BrokerSection } from './BrokerSection';
import { TransportSection } from './TransportSection';
import { WarehouseSection } from './WarehouseSection';

const STATUS: Record<string, ['neutral' | 'info' | 'success', string]> = { draft: ['neutral', 'Draft'], active: ['info', 'Active'], completed: ['success', 'Completed'] };

export function ControlRoom() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['shipment', id], queryFn: () => api<ShipmentDetail>(`/cr/shipments/${id}`), refetchInterval: LIVE_MS });
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const d = q.data!;
  const s = d.shipment;
  const st = STATUS[s.status] ?? ['neutral', s.status];
  const leo = d.milestones.find((m) => m.type === 'leo');
  const sb = d.milestones.find((m) => m.type === 'sb_filing');
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            <Link to="/shipments" className="underline">Shipments</Link> / {s.ref}
          </p>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-xl font-semibold text-slate-900">
            {s.ref} <Badge tone={st[0]}>{st[1]}</Badge>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {s.goodsDescription ?? 'No goods description yet'} · {[s.originCountry, s.destCountry].filter(Boolean).join(' → ') || 'route not set'}
            {s.mode && ` · ${modeLabel(s.mode)}`}
          </p>
          <p className="text-xs text-slate-500">Last updated {fmtDateTime(s.updatedAt)}{q.isFetching && ' · refreshing…'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to={`/shipments/${s.id}/edit`}>
            <Button variant="secondary">
              <Pencil className="size-4" /> Edit details
            </Button>
          </Link>
          {s.status === 'draft' && <DraftActions detail={d} />}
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
      {s.status !== 'draft' && <RequestsPanel viewer="exporter" detail={d} />}
      {s.status !== 'cancelled' && <TransportSection shipmentId={s.id} active={s.status === 'active' || s.status === 'completed'} dispatchPlace={s.dispatchPlace} />}
      {s.status !== 'cancelled' && <WarehouseSection shipmentId={s.id} active={s.status === 'active' || s.status === 'completed'} dispatchPlace={s.dispatchPlace} />}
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
      <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div className="h-full bg-slate-900 transition-all" style={{ width: `${Math.round((ready / checks.length) * 100)}%` }} />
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
