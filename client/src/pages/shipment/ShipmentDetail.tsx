import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AlertOctagon, ArrowLeft, Ban, CalendarClock, ClipboardList, FileText, MessageSquare, Plus, Sparkles, Star, Trash2, Users } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage } from '@/lib/api';
import { SERVICE_CATEGORIES, cargoLabel, laneLabel, portLabel, roleLabel } from '@/lib/meta';
import { fmtDate, fmtMoney, fmtNum, timeAgo } from '@/lib/format';
import type { ActivityRow, MatchResult, ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, Empty, ErrorBox, Field, KeyValue, Modal, Progress, Select, Spinner, StatusBadge, Tabs, VerifiedMark } from '@/components/ui';
import { ProviderCard } from '@/components/ProviderCard';
import { ChatPanel } from '@/components/ChatPanel';
import { ModeIcon } from '../Shipments';
import { MilestonesTab } from './MilestonesTab';
import { TasksTab } from './TasksTab';
import { DocumentsTab } from './DocumentsTab';

type Tab = 'overview' | 'milestones' | 'tasks' | 'documents' | 'partners' | 'messages' | 'activity';

export function ShipmentDetailPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) ?? 'overview';
  const { data, error, loading, reload } = useApi<ShipmentDetail>(`/shipments/${id}`, { live: (e) => e.shipmentId === id });

  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorBox error={error} />;
  const s = data.shipment;
  const missingDocs = data.checklist.filter((c) => c.status === 'missing' || c.status === 'rejected').length;

  return (
    <>
      <Link to="/shipments" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ArrowLeft className="size-3" /> Shipments</Link>
      <div className="card mb-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-brand-700">{s.ref}</span>
              {s.external_ref && <Badge>{s.external_ref}</Badge>}
              <StatusBadge status={s.status} />
              {data.access.roles.filter((r) => r !== 'exporter').map((r) => <Badge key={r} tone="indigo">You: {roleLabel(r)}</Badge>)}
            </div>
            <h1 className="mt-1 text-xl font-semibold text-slate-900">{s.title}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-slate-500">
              <ModeIcon mode={s.mode} />
              {s.origin_city ?? '—'} · {portLabel(s.origin_port)} → {s.destination_port ?? ''} {s.destination_country}
              {!data.access.isOwner && <span>· Exporter: <b className="text-slate-700">{s.exporter.name}</b></span>}
            </div>
          </div>
          <div className="w-56">
            <div className="mb-1 flex justify-between text-xs text-slate-500"><span>Milestones</span><span>{data.progress}%</span></div>
            <Progress value={data.progress} tone={data.stats.delayedMilestones ? 'rose' : 'brand'} />
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
              {data.stats.delayedMilestones > 0 && <Badge tone="rose"><AlertOctagon className="size-3" /> {data.stats.delayedMilestones} delayed</Badge>}
              {data.stats.overdueTasks > 0 && <Badge tone="rose">{data.stats.overdueTasks} overdue tasks</Badge>}
              {missingDocs > 0 && <Badge tone="amber">{missingDocs} docs missing</Badge>}
              <Badge>{data.stats.openTasks} open tasks</Badge>
            </div>
          </div>
        </div>
      </div>

      <Tabs<Tab>
        tabs={[
          { id: 'overview', label: 'Overview' },
          { id: 'milestones', label: <span className="flex items-center gap-1.5"><CalendarClock className="size-4" /> Milestones</span> },
          { id: 'tasks', label: <span className="flex items-center gap-1.5"><ClipboardList className="size-4" /> Tasks ({data.stats.openTasks})</span> },
          { id: 'documents', label: <span className="flex items-center gap-1.5"><FileText className="size-4" /> Documents ({data.stats.documents})</span> },
          { id: 'partners', label: <span className="flex items-center gap-1.5"><Users className="size-4" /> Partners ({data.parties.length - 1})</span> },
          { id: 'messages', label: <span className="flex items-center gap-1.5"><MessageSquare className="size-4" /> Messages</span> },
          { id: 'activity', label: 'Activity' },
        ]}
        value={tab}
        onChange={(t) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true })}
      />
      <div className="mt-5">
        {tab === 'overview' && <Overview data={data} reload={reload} />}
        {tab === 'milestones' && <MilestonesTab data={data} reload={reload} />}
        {tab === 'tasks' && <TasksTab data={data} reload={reload} />}
        {tab === 'documents' && <DocumentsTab data={data} reload={reload} />}
        {tab === 'partners' && <PartnersTab data={data} reload={reload} />}
        {tab === 'messages' && (
          <div className="card h-[65vh] overflow-hidden">
            <ChatPanel conversationId={data.conversationId} className="h-full" />
          </div>
        )}
        {tab === 'activity' && <ActivityTab shipmentId={s.id} />}
      </div>
    </>
  );
}

function Overview({ data, reload }: { data: ShipmentDetail; reload: () => void }) {
  const s = data.shipment;
  const [editing, setEditing] = useState(false);
  const next = data.milestones.find((m) => m.status !== 'done' && m.status !== 'skipped');
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="space-y-5 lg:col-span-2">
        <Card title="Shipment details" action={data.access.isOwner && s.status !== 'cancelled' && <Button size="sm" variant="ghost" icon={<Ban className="size-3.5" />} onClick={() => setEditing(true)}>Cancel shipment</Button>}>
          <KeyValue
            items={[
              ['Consignee', s.consignee],
              ['Incoterm', s.incoterm],
              ['Cargo', cargoLabel(s.cargo_type)],
              ['Commodity', s.commodity],
              ['HS code', s.hs_code],
              ['Trade lane', s.trade_lane ? laneLabel(s.trade_lane) : '—'],
              ['Gross weight', fmtNum(s.gross_weight_kg, ' kg')],
              ['Volume', fmtNum(s.volume_cbm, ' CBM')],
              ['Packages', fmtNum(s.packages)],
              ['Equipment', s.container_type ? `${s.container_count ?? 1} × ${s.container_type}` : '—'],
              ['Invoice value', fmtMoney(s.cargo_value, s.currency)],
              ['Cargo ready', fmtDate(s.ready_date)],
            ]}
          />
          {s.notes && <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">{s.notes}</p>}
        </Card>
        <Card title="Document checklist" action={<Link to="?tab=documents" className="text-xs font-medium text-brand-700">Manage</Link>} bodyClass="p-0">
          <ul className="divide-y divide-slate-100">
            {data.checklist.map((c) => (
              <li key={c.type} className="flex items-center justify-between px-4 py-2 text-sm">
                <span>
                  {c.label}
                  <span className="ml-2 text-xs text-slate-400">{roleLabel(c.responsible)}</span>
                </span>
                <StatusBadge status={c.status} />
              </li>
            ))}
          </ul>
        </Card>
        {data.access.isOwner && s.status === 'delivered' && <RatePartners data={data} reload={reload} />}
      </div>
      <div className="space-y-5">
        <Card title="Next milestone">
          {next ? (
            <div>
              <div className="font-medium">{next.label}</div>
              <div className="mt-1 text-xs text-slate-500">{roleLabel(next.owner_role)} · planned {fmtDate(next.planned_at)}</div>
              <div className="mt-2"><StatusBadge status={next.status} /></div>
            </div>
          ) : (
            <div className="text-sm text-emerald-700">All milestones complete 🎉</div>
          )}
        </Card>
        <Card title="Partners" action={<Link to="?tab=partners" className="text-xs font-medium text-brand-700">Manage</Link>} bodyClass="p-0">
          <ul className="divide-y divide-slate-100">
            {data.parties.map((p) => (
              <li key={`${p.org_id}-${p.role}`} className="px-4 py-2">
                <div className="flex items-center gap-1 text-sm font-medium">{p.name} <VerifiedMark verified={p.verification_status === 'verified'} /></div>
                <div className="text-xs text-slate-500">{roleLabel(p.role)}</div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title="Cancel this shipment?"
        footer={<Button variant="danger" onClick={async () => { await api(`/shipments/${s.id}`, { method: 'PATCH', body: { status: 'cancelled' } }); setEditing(false); reload(); }}>Cancel shipment</Button>}
      >
        <p className="text-sm text-slate-600">All partners will be notified. Reminders and exception alerts stop for cancelled shipments.</p>
      </Modal>
    </div>
  );
}

function RatePartners({ data, reload }: { data: ShipmentDetail; reload: () => void }) {
  const partners = data.parties.filter((p) => p.role !== 'exporter' && !data.reviews.some((r) => r.provider_org_id === p.org_id));
  const unique = partners.filter((p, i) => partners.findIndex((x) => x.org_id === p.org_id) === i);
  const [form, setForm] = useState<Record<string, { rating: number; on_time: boolean; comment: string }>>({});
  if (!unique.length) return null;
  return (
    <Card title={<span className="flex items-center gap-1.5"><Star className="size-4 text-amber-500" /> Rate your partners</span>}>
      <p className="mb-3 text-xs text-slate-500">Ratings feed Smart Match, helping every exporter choose reliable partners.</p>
      <div className="space-y-3">
        {unique.map((p) => {
          const v = form[p.org_id] ?? { rating: 5, on_time: true, comment: '' };
          const upd = (x: Partial<typeof v>) => setForm((f) => ({ ...f, [p.org_id]: { ...v, ...x } }));
          return (
            <div key={p.org_id} className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 p-3">
              <div className="w-48 text-sm font-medium">{p.name}</div>
              <div className="flex">{[1, 2, 3, 4, 5].map((n) => <button key={n} onClick={() => upd({ rating: n })} className={n <= v.rating ? 'text-amber-500' : 'text-slate-300'}>★</button>)}</div>
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={v.on_time} onChange={(e) => upd({ on_time: e.target.checked })} /> On time</label>
              <input className="input flex-1" placeholder="Comment (optional)" value={v.comment} onChange={(e) => upd({ comment: e.target.value })} />
              <Button size="sm" onClick={async () => { await api(`/shipments/${data.shipment.id}/reviews`, { body: { provider_org_id: p.org_id, ...v, comment: v.comment || undefined } }); reload(); }}>Submit</Button>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function PartnersTab({ data, reload }: { data: ShipmentDetail; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  const s = data.shipment;
  const covered = new Set(data.parties.map((p) => p.role));
  const neededRoles = [...new Set(data.milestones.map((m) => m.owner_role))].filter((r) => r !== 'exporter' && !covered.has(r));

  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <Card className="lg:col-span-2" title="Partners on this shipment" action={data.access.isOwner && <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setAdding(true)}>Add partner</Button>} bodyClass="p-0">
        <table className="table-base">
          <thead><tr><th>Organisation</th><th>Role</th><th>Contact</th><th>Open tasks</th><th></th></tr></thead>
          <tbody>
            {data.parties.map((p) => (
              <tr key={`${p.org_id}-${p.role}`}>
                <td>
                  <Link to={p.role === 'exporter' ? '#' : `/directory/${p.org_id}`} className="flex items-center gap-1 font-medium hover:text-brand-700">{p.name} <VerifiedMark verified={p.verification_status === 'verified'} /></Link>
                  <div className="text-xs text-slate-400">{p.city}</div>
                </td>
                <td><Badge tone={p.role === 'exporter' ? 'slate' : 'brand'}>{roleLabel(p.role)}</Badge></td>
                <td className="text-xs text-slate-500">{p.phone}<br />{p.email}</td>
                <td>{data.tasks.filter((t) => t.assignee_org_id === p.org_id && ['assigned', 'acknowledged', 'in_progress', 'blocked'].includes(t.status)).length}</td>
                <td className="text-right">
                  {data.access.isOwner && p.role !== 'exporter' && (
                    <Button size="sm" variant="ghost" title="Remove" onClick={async () => { try { await api(`/shipments/${s.id}/parties/${p.org_id}/${p.role}`, { method: 'DELETE' }); reload(); } catch (e) { alert(errorMessage(e)); } }}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Coverage" className="h-fit">
        {neededRoles.length ? (
          <>
            <p className="mb-2 text-sm text-slate-600">No partner yet for milestones owned by:</p>
            <div className="flex flex-wrap gap-1">{neededRoles.map((r) => <Badge key={r} tone="amber">{roleLabel(r)}</Badge>)}</div>
            {data.access.isOwner && (
              <div className="mt-4 flex flex-col gap-2">
                <Button size="sm" icon={<Sparkles className="size-3.5" />} onClick={() => setAdding(true)}>Find with Smart Match</Button>
                <Link to={`/requests/new?shipment=${s.id}&category=${neededRoles[0]}`}><Button size="sm" variant="secondary" className="w-full">Request quotes instead</Button></Link>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-emerald-700">Every milestone has a responsible partner.</p>
        )}
      </Card>
      {adding && <AddPartnerModal data={data} defaultRole={neededRoles[0] ?? 'freight_forwarder'} onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
    </div>
  );
}

function AddPartnerModal({ data, defaultRole, onClose, onDone }: { data: ShipmentDetail; defaultRole: string; onClose: () => void; onDone: () => void }) {
  const s = data.shipment;
  const [role, setRole] = useState(defaultRole);
  const [assignTasks, setAssignTasks] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<MatchResult[] | null>(null);
  useEffect(() => {
    let live = true;
    setRes(null);
    api<{ results: MatchResult[] }>('/match', {
      body: { category: role, mode: s.mode, originCity: s.origin_city, originPort: s.origin_port, destinationCountry: s.destination_country, cargoType: s.cargo_type, limit: 8 },
    })
      .then((r) => live && setRes(r.results.filter((m) => !data.parties.some((p) => p.org_id === m.provider.id && p.role === role))))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [role, s, data.parties]);

  const add = async (orgId: string) => {
    setError(null);
    try {
      await api(`/shipments/${s.id}/parties`, { body: { org_id: orgId, role } });
      if (assignTasks) {
        for (const m of data.milestones.filter((x) => x.owner_role === role && x.status !== 'done' && x.status !== 'skipped')) {
          await api(`/shipments/${s.id}/tasks`, { body: { title: m.label, category: role, assignee_org_id: orgId, milestone_code: m.code, due_at: m.planned_at, description: `Complete "${m.label}" and update the milestone.` } });
        }
      }
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Modal open onClose={onClose} wide title="Add a partner">
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Field label="Role on this shipment">
          <Select options={SERVICE_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))} value={role} onChange={(e) => setRole(e.target.value)} />
        </Field>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={assignTasks} onChange={(e) => setAssignTasks(e.target.checked)} />
          Assign this role's milestones as tasks ({data.milestones.filter((m) => m.owner_role === role && m.status !== 'done').length})
        </label>
      </div>
      <ErrorBox error={error} />
      {!res ? (
        <Spinner label="Ranking providers…" />
      ) : res.length ? (
        <div className="grid gap-2 md:grid-cols-2">
          {res.map((m) => (
            <ProviderCard key={m.provider.id} p={m.provider} match={m} actions={<Button size="sm" onClick={() => add(m.provider.id)}>Add as {roleLabel(role)}</Button>} />
          ))}
        </div>
      ) : (
        <Empty title="No providers offer this service" />
      )}
    </Modal>
  );
}

function ActivityTab({ shipmentId }: { shipmentId: string }) {
  const { data, loading } = useApi<ActivityRow[]>(`/shipments/${shipmentId}/activity`, { live: (e) => e.shipmentId === shipmentId });
  if (loading && !data) return <Spinner />;
  return (
    <Card title="Audit trail" bodyClass="p-0">
      {data?.length ? (
        <ul className="divide-y divide-slate-100">
          {data.map((a) => (
            <li key={a.id} className="flex items-start justify-between gap-4 px-4 py-2.5">
              <div>
                <div className="text-sm text-slate-800">{a.summary}</div>
                <div className="text-xs text-slate-400">{a.actor_label}</div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-xs text-slate-400">{timeAgo(a.created_at)}</span>
                {a.source !== 'ui' && <Badge tone={a.source === 'system' ? 'amber' : 'indigo'}>{a.source}</Badge>}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No activity yet" />
      )}
    </Card>
  );
}

