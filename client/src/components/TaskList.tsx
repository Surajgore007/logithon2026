import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, Link2, Play, ThumbsUp, X } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { api, errorMessage } from '@/lib/api';
import { roleLabel } from '@/lib/meta';
import { fmtDateTime, isOverdue } from '@/lib/format';
import type { Task } from '@/lib/types';
import { Badge, Button, ErrorBox, Field, Modal, StatusBadge, Textarea, cx } from './ui';

const OPEN = ['assigned', 'acknowledged', 'in_progress', 'blocked'];

/** Task table with role-aware actions: assignees acknowledge / start / complete / block; exporters cancel or reopen. */
export function TaskList({ tasks, ownerView, onChanged, showShipment, onGuestLink }: { tasks: Task[]; ownerView?: boolean; onChanged: () => void; showShipment?: boolean; onGuestLink?: (t: Task) => void }) {
  const { org } = useAuth();
  const [blocking, setBlocking] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const update = async (t: Task, body: Record<string, unknown>) => {
    setBusy(t.id);
    setError(null);
    try {
      await api(`/tasks/${t.id}`, { method: 'PATCH', body });
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {error && <div className="p-3"><ErrorBox error={error} /></div>}
      <div className="overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th>Task</th>
              {showShipment && <th>Shipment</th>}
              <th>Assigned to</th>
              <th>Due</th>
              <th>Status</th>
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => {
              const mine = t.assignee_org_id === org?.id;
              const open = OPEN.includes(t.status);
              const overdue = open && isOverdue(t.due_at);
              return (
                <tr key={t.id} className={cx(t.status === 'blocked' && 'bg-rose-50/50')}>
                  <td className="max-w-sm">
                    <div className="flex items-center gap-1.5 font-medium text-slate-800">
                      {t.title}
                      {t.priority !== 'normal' && t.priority !== 'low' && <Badge tone={t.priority === 'urgent' ? 'rose' : 'amber'}>{t.priority}</Badge>}
                    </div>
                    {t.description && <div className="mt-0.5 line-clamp-2 text-xs text-slate-500">{t.description}</div>}
                    {t.blocked_reason && (
                      <div className="mt-1 flex items-center gap-1 text-xs text-rose-700"><AlertTriangle className="size-3" /> {t.blocked_reason}</div>
                    )}
                  </td>
                  {showShipment && (
                    <td className="text-xs">
                      <Link to={`/shipments/${t.shipment_id}?tab=tasks`} className="font-medium text-brand-700">{t.shipment_ref}</Link>
                      <div className="text-slate-400">{t.exporter_name}</div>
                    </td>
                  )}
                  <td className="text-xs">
                    <div className="font-medium text-slate-700">{mine ? 'You' : t.assignee_name}</div>
                    {t.category && <div className="text-slate-400">{roleLabel(t.category)}</div>}
                  </td>
                  <td className={cx('text-xs whitespace-nowrap', overdue ? 'font-medium text-rose-600' : 'text-slate-500')}>
                    {fmtDateTime(t.due_at)}
                    {overdue && <div>Overdue</div>}
                  </td>
                  <td><StatusBadge status={t.status} /></td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {mine && t.status === 'assigned' && (
                        <Button size="sm" loading={busy === t.id} icon={<ThumbsUp className="size-3.5" />} onClick={() => update(t, { status: 'acknowledged' })}>Acknowledge</Button>
                      )}
                      {mine && (t.status === 'acknowledged' || t.status === 'blocked') && (
                        <Button size="sm" variant="secondary" icon={<Play className="size-3.5" />} onClick={() => update(t, { status: 'in_progress' })}>Start</Button>
                      )}
                      {(mine || ownerView) && open && (
                        <Button size="sm" variant="success" icon={<Check className="size-3.5" />} onClick={() => update(t, { status: 'completed' })}>Complete</Button>
                      )}
                      {mine && open && t.status !== 'blocked' && (
                        <Button size="sm" variant="ghost" title="Report a blocker" onClick={() => setBlocking(t)}><AlertTriangle className="size-3.5 text-rose-600" /></Button>
                      )}
                      {ownerView && open && onGuestLink && (
                        <Button size="sm" variant="ghost" title="Secure update link for partners without login" onClick={() => onGuestLink(t)}><Link2 className="size-3.5" /></Button>
                      )}
                      {ownerView && open && (
                        <Button size="sm" variant="ghost" title="Cancel task" onClick={() => confirm('Cancel this task?') && update(t, { status: 'cancelled' })}><X className="size-3.5" /></Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {blocking && <BlockModal task={blocking} onClose={() => setBlocking(null)} onSubmit={async (reason) => { await update(blocking, { status: 'blocked', blocked_reason: reason }); setBlocking(null); }} />}
    </>
  );
}

function BlockModal({ task, onClose, onSubmit }: { task: Task; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  return (
    <Modal open onClose={onClose} title={`Report a blocker: ${task.title}`} footer={<Button variant="danger" disabled={!reason} onClick={() => onSubmit(reason)}>Mark blocked</Button>}>
      <p className="mb-3 text-sm text-slate-600">The exporter and all parties receive an exception alert immediately.</p>
      <Field label="What is blocking you?">
        <Textarea placeholder="e.g. Waiting for corrected packing list; container not released by line" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}
