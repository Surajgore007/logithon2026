import { useState } from 'react';
import { Link2, Plus } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { SERVICE_CATEGORIES, TASK_PRIORITIES, roleLabel } from '@/lib/meta';
import { fromLocalInput, titleCase } from '@/lib/format';
import type { ShipmentDetail, Task } from '@/lib/types';
import { Button, Card, Empty, ErrorBox, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { TaskList } from '@/components/TaskList';

export function TasksTab({ data, reload }: { data: ShipmentDetail; reload: () => void }) {
  const [creating, setCreating] = useState(false);
  const [linkFor, setLinkFor] = useState<Task | null>(null);
  return (
    <Card
      title="Activities & assignments"
      action={data.access.isOwner && data.shipment.status !== 'cancelled' && <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>Assign task</Button>}
      bodyClass="p-0"
    >
      {data.tasks.length ? (
        <TaskList tasks={data.tasks} ownerView={data.access.isOwner} onChanged={reload} onGuestLink={data.access.isOwner ? setLinkFor : undefined} />
      ) : (
        <Empty title="No tasks yet" body="Add partners to auto-assign their milestones, or assign a task manually." />
      )}
      {creating && <CreateTaskModal data={data} onClose={() => setCreating(false)} onDone={() => { setCreating(false); reload(); }} />}
      {linkFor && <GuestLinkModal task={linkFor} onClose={() => setLinkFor(null)} />}
    </Card>
  );
}

function CreateTaskModal({ data, onClose, onDone }: { data: ShipmentDetail; onClose: () => void; onDone: () => void }) {
  const partners = data.parties.filter((p) => p.role !== 'exporter');
  const [f, setF] = useState({
    title: '',
    description: '',
    assignee_org_id: partners[0]?.org_id ?? '',
    category: partners[0]?.role ?? 'freight_forwarder',
    milestone_code: '',
    priority: 'normal',
    due_at: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      await api(`/shipments/${data.shipment.id}/tasks`, {
        body: { ...f, description: f.description || null, milestone_code: f.milestone_code || null, due_at: fromLocalInput(f.due_at) },
      });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Assign a task" footer={<Button loading={busy} disabled={!f.title || !f.assignee_org_id} onClick={save}>Assign</Button>}>
      <div className="space-y-3">
        <ErrorBox error={error} />
        {!partners.length && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">Add a partner first (Partners tab).</p>}
        <Field label="Task"><Input placeholder="e.g. Share VGM declaration" value={f.title} onChange={set('title')} /></Field>
        <Field label="Details"><Textarea value={f.description} onChange={set('description')} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Assign to">
            <Select
              options={partners.map((p) => ({ value: `${p.org_id}|${p.role}`, label: `${p.name} (${roleLabel(p.role)})` }))}
              value={`${f.assignee_org_id}|${f.category}`}
              onChange={(e) => {
                const [org, role] = e.target.value.split('|');
                setF((x) => ({ ...x, assignee_org_id: org, category: role }));
              }}
            />
          </Field>
          <Field label="Category"><Select options={SERVICE_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))} value={f.category} onChange={set('category')} /></Field>
          <Field label="Linked milestone" hint="Completing the task completes the milestone">
            <Select options={data.milestones.filter((m) => m.status !== 'done').map((m) => ({ value: m.code, label: m.label }))} placeholder="None" value={f.milestone_code} onChange={set('milestone_code')} />
          </Field>
          <Field label="Priority"><Select options={TASK_PRIORITIES.map((p) => ({ value: p, label: titleCase(p) }))} value={f.priority} onChange={set('priority')} /></Field>
          <Field label="Due" className="col-span-2"><Input type="datetime-local" value={f.due_at} onChange={set('due_at')} /></Field>
        </div>
      </div>
    </Modal>
  );
}

function GuestLinkModal({ task, onClose }: { task: Task; onClose: () => void }) {
  const [contact, setContact] = useState('');
  const [res, setRes] = useState<{ url: string; share: { whatsapp: string; message: string } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} title={<span className="flex items-center gap-1.5"><Link2 className="size-4" /> Secure update link</span>}>
      <p className="mb-3 text-sm text-slate-600">
        For partners without an account or system integration (e.g. a truck driver or a small CHA). The link lets them acknowledge <b>{task.title}</b>, update its status and milestone, and upload documents. It expires in 14 days and every action is logged against <b>{task.assignee_name}</b>.
      </p>
      <ErrorBox error={error} />
      {!res ? (
        <div className="flex gap-2">
          <Input placeholder="Recipient (e.g. Driver Ramesh +91 98…)" value={contact} onChange={(e) => setContact(e.target.value)} />
          <Button
            onClick={async () => {
              try {
                setRes(await api(`/tasks/${task.id}/guest-links`, { body: { contact_label: contact || null } }));
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            Generate
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <Input readOnly value={res.url} onFocus={(e) => e.target.select()} />
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => navigator.clipboard.writeText(res.url)}>Copy link</Button>
            <a href={res.share.whatsapp} target="_blank" rel="noreferrer"><Button variant="success">Share on WhatsApp</Button></a>
          </div>
        </div>
      )}
    </Modal>
  );
}
