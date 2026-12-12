import { useState } from 'react';
import { Check, Clock, Pencil, Plus } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { api, errorMessage } from '@/lib/api';
import { MILESTONE_STATUSES, SERVICE_CATEGORIES, roleLabel } from '@/lib/meta';
import { fmtDateTime, fromLocalInput, isOverdue, titleCase, toLocalInput } from '@/lib/format';
import type { Milestone, ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, Select, StatusBadge, Textarea, cx } from '@/components/ui';

export function MilestonesTab({ data, reload }: { data: ShipmentDetail; reload: () => void }) {
  const { org } = useAuth();
  const [editing, setEditing] = useState<Milestone | null>(null);
  const [adding, setAdding] = useState(false);
  const linkedTask = (m: Milestone) => data.tasks.find((t) => t.milestone_code === m.code && t.assignee_org_id === org?.id);
  const canEdit = (m: Milestone) => data.access.isOwner || data.access.roles.includes(m.owner_role) || !!linkedTask(m);

  return (
    <Card
      title="Milestone timeline"
      action={data.access.isOwner && <Button size="sm" variant="secondary" icon={<Plus className="size-3.5" />} onClick={() => setAdding(true)}>Custom milestone</Button>}
    >
      <ol className="relative ml-3 border-l-2 border-slate-200">
        {data.milestones.map((m) => {
          const done = m.status === 'done';
          const late = m.status === 'delayed' || (!done && m.status !== 'skipped' && isOverdue(m.planned_at));
          const owner = data.parties.find((p) => p.role === m.owner_role);
          return (
            <li key={m.id} className="relative mb-5 ml-6 last:mb-0">
              <span
                className={cx(
                  'absolute -left-[35px] flex size-6 items-center justify-center rounded-full ring-4 ring-white',
                  done ? 'bg-emerald-500 text-white' : late ? 'bg-rose-500 text-white' : m.status === 'in_progress' ? 'bg-sky-500 text-white' : 'bg-slate-200 text-slate-500',
                )}
              >
                {done ? <Check className="size-3.5" /> : <Clock className="size-3" />}
              </span>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cx('font-medium', done ? 'text-slate-800' : 'text-slate-700')}>{m.label}</span>
                    <StatusBadge status={late && m.status !== 'delayed' ? 'delayed' : m.status} label={late && m.status !== 'delayed' ? 'Overdue' : undefined} />
                    {m.is_departure && <Badge tone="indigo">Departure</Badge>}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {roleLabel(m.owner_role)}
                    {owner && m.owner_role !== 'exporter' ? ` · ${owner.name}` : m.owner_role !== 'exporter' ? ' · ⚠ no partner assigned' : ''}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    Planned {fmtDateTime(m.planned_at)}
                    {m.actual_at && <span className="text-emerald-700"> · Actual {fmtDateTime(m.actual_at)}</span>}
                    {m.location && <span> · {m.location}</span>}
                  </div>
                  {m.note && <div className="mt-1 rounded bg-slate-50 px-2 py-1 text-xs text-slate-600">{m.note}</div>}
                  {m.updated_by_label && (
                    <div className="mt-1 text-[11px] text-slate-400">
                      Updated by {m.updated_by_label}
                      {m.source && m.source !== 'ui' && ` via ${m.source}`}
                    </div>
                  )}
                </div>
                {canEdit(m) && data.shipment.status !== 'cancelled' && (
                  <div className="flex gap-1">
                    {!done && (
                      <Button size="sm" variant="success" icon={<Check className="size-3.5" />} onClick={async () => { await api(`/shipments/${data.shipment.id}/milestones/${m.id}`, { method: 'PATCH', body: { status: 'done' } }); reload(); }}>
                        Done
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(m)}>Update</Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {editing && <MilestoneModal shipmentId={data.shipment.id} m={editing} isOwner={data.access.isOwner} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {adding && <AddMilestoneModal data={data} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
    </Card>
  );
}

function MilestoneModal({ shipmentId, m, isOwner, onClose, onSaved }: { shipmentId: string; m: Milestone; isOwner: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ status: m.status, actual_at: toLocalInput(m.actual_at), planned_at: toLocalInput(m.planned_at), location: m.location ?? '', note: m.note ?? '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/shipments/${shipmentId}/milestones/${m.id}`, {
        method: 'PATCH',
        body: {
          status: f.status,
          actual_at: fromLocalInput(f.actual_at),
          ...(isOwner && { planned_at: fromLocalInput(f.planned_at) }),
          location: f.location || null,
          note: f.note || null,
        },
      });
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Update: ${m.label}`} footer={<Button loading={busy} onClick={save}>Save update</Button>}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <Field label="Status">
          <Select options={MILESTONE_STATUSES.map((s) => ({ value: s, label: titleCase(s) }))} value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value as Milestone['status'] }))} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Actual date & time"><Input type="datetime-local" value={f.actual_at} onChange={(e) => setF((x) => ({ ...x, actual_at: e.target.value }))} /></Field>
          <Field label="Planned date & time" hint={isOwner ? undefined : 'Only the exporter can re-plan'}>
            <Input type="datetime-local" disabled={!isOwner} value={f.planned_at} onChange={(e) => setF((x) => ({ ...x, planned_at: e.target.value }))} />
          </Field>
        </div>
        <Field label="Location"><Input placeholder="e.g. JNPT CFS gate 3" value={f.location} onChange={(e) => setF((x) => ({ ...x, location: e.target.value }))} /></Field>
        <Field label="Note for all parties"><Textarea value={f.note} onChange={(e) => setF((x) => ({ ...x, note: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}

function AddMilestoneModal({ data, onClose, onSaved }: { data: ShipmentDetail; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ label: '', owner_role: 'exporter', planned_at: '', after_code: '' });
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      open
      onClose={onClose}
      title="Add custom milestone"
      footer={
        <Button
          onClick={async () => {
            try {
              await api(`/shipments/${data.shipment.id}/milestones`, { body: { label: f.label, owner_role: f.owner_role, planned_at: fromLocalInput(f.planned_at), after_code: f.after_code || null } });
              onSaved();
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          Add
        </Button>
      }
    >
      <div className="space-y-3">
        <ErrorBox error={error} />
        <Field label="Label"><Input placeholder="e.g. Pre-shipment inspection passed" value={f.label} onChange={(e) => setF((x) => ({ ...x, label: e.target.value }))} /></Field>
        <Field label="Owner">
          <Select options={[{ value: 'exporter', label: 'Exporter' }, ...SERVICE_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))]} value={f.owner_role} onChange={(e) => setF((x) => ({ ...x, owner_role: e.target.value }))} />
        </Field>
        <Field label="Insert after"><Select options={data.milestones.map((m) => ({ value: m.code, label: m.label }))} placeholder="At the end" value={f.after_code} onChange={(e) => setF((x) => ({ ...x, after_code: e.target.value }))} /></Field>
        <Field label="Planned"><Input type="datetime-local" value={f.planned_at} onChange={(e) => setF((x) => ({ ...x, planned_at: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}
