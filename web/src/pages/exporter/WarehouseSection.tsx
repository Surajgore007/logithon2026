import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  WAREHOUSE_ASSIGNMENT_STATUSES, WAREHOUSE_RESPONSIBILITIES, warehouseMilestoneLabel, warehouseResponsibilityLabel,
} from '@softlink/shared';
import { api, errorMessage } from '@/lib/api';
import { fmtBytes, fmtDateTime } from '@/lib/format';
import { LIVE_MS } from '@/lib/hooks';
import { Badge, Button, Card, Field, Input, Modal, Notice, Select, Textarea, useToast } from '@/components/ui';

interface WarehouseData {
  active: {
    assignment: {
      id: string;
      status: string;
      facilityName: string;
      contactName: string;
      email: string;
      mobile: string | null;
      facilityAddress: string;
      expectedArrivalDate: string | null;
      expectedPackages: number | null;
      responsibility: string;
      stuffingLocation: string;
      handlingInstructions: string | null;
      responseNote: string | null;
      respondedAt: string | null;
      closedReason: string | null;
    };
    invitation: { id: string; email: string; expiresAt: string; delivery: string; state: string | null; firstOpenedAt: string | null; firstAcceptedAt: string | null } | null;
    milestones: { id: string; type: string; occurredAt: string; recordedAt: string; packagesConfirmed: number | null; discrepancyCount: number | null; condition: string | null; containerNo: string | null; sealNo: string | null; remarks: string | null; documentId: string | null; source: string; recordedByName: string }[];
    handovers: { id: string; receiverName: string; receiverOrg: string | null; handedAt: string; packages: number | null; condition: string | null; containerNo: string | null; sealNo: string | null; remarks: string | null; documentId: string | null; ackStatus: string; ackByName: string | null; ackAt: string | null; ackNote: string | null }[];
    messages: { id: string; kind: string; authorType: string; authorName: string; body: string; createdAt: string }[];
    documents: { id: string; docType: string; title: string; filename: string; sizeBytes: number; version: number; uploaderType: string; uploaderName: string; createdAt: string }[];
  } | null;
  history: { id: string; facilityName: string; status: string; respondedAt: string | null; responseNote: string | null; closedReason: string | null }[];
  inviteDeliveryAvailable: boolean;
}

const TONE: Record<string, 'neutral' | 'info' | 'success' | 'warning' | 'danger'> = {
  invited: 'info',
  awaiting_response: 'info',
  accepted: 'success',
  rejected: 'danger',
  withdrawn: 'neutral',
  expired: 'warning',
  completed: 'success',
  awaiting: 'warning',
  acknowledged: 'success',
  disputed: 'danger',
  resolved: 'info',
};

const INV_STATE: Record<string, string> = {
  email_sent: 'Emailed (waiting to open)',
  dev_outbox: 'Link generated (dev outbox)',
  shared_manually: 'Link copied / shared manually',
  opened: 'Opened by partner',
  redeemed: 'Email verified',
  accepted: 'Accepted',
  rejected: 'Rejected',
  expired: 'Expired',
  revoked: 'Revoked',
  email_failed: 'Email delivery failed',
};

export function WarehouseSection({ shipmentId, active, dispatchPlace }: { shipmentId: string; active: boolean; dispatchPlace?: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['warehouse-cr', shipmentId], queryFn: () => api<WarehouseData>(`/cr/shipments/${shipmentId}/warehouse`), refetchInterval: LIVE_MS });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [ackTarget, setAckTarget] = useState<{ id: string; decision: 'acknowledge' | 'dispute' | 'resolve' } | null>(null);
  const [ackNote, setAckNote] = useState('');
  const [msg, setMsg] = useState('');

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['warehouse-cr', shipmentId] });
    void qc.invalidateQueries({ queryKey: ['shipment', shipmentId] });
  };

  const reissue = useMutation({
    mutationFn: (aid: string) => api<{ inviteLink: string }>(`/cr/warehouse/${aid}/reissue`, { method: 'POST' }),
    onSuccess: (r) => {
      setGeneratedLink(r.inviteLink);
      toast.success('New Warehouse / CFS link issued (older links revoked)');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const linkCopied = useMutation({
    mutationFn: (aid: string) => api(`/cr/warehouse/${aid}/link-copied`, { method: 'POST' }),
    onSuccess: () => refresh(),
  });

  const withdraw = useMutation({
    mutationFn: (aid: string) => api(`/cr/warehouse/${aid}/withdraw`, { method: 'POST', body: { reason: withdrawReason } }),
    onSuccess: () => {
      setWithdrawOpen(false);
      setWithdrawReason('');
      setGeneratedLink(null);
      toast.success('Warehouse / CFS access withdrawn');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const ack = useMutation({
    mutationFn: ({ aid, hid, decision, note }: { aid: string; hid: string; decision: 'acknowledge' | 'dispute' | 'resolve'; note?: string }) =>
      api(`/cr/warehouse/${aid}/handovers/${hid}/ack`, { method: 'POST', body: { decision, note: note || null } }),
    onSuccess: () => {
      setAckTarget(null);
      setAckNote('');
      toast.success('Handover response recorded');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const sendMsg = useMutation({
    mutationFn: (aid: string) => api(`/cr/warehouse/${aid}/messages`, { method: 'POST', body: { body: msg, kind: 'message' } }),
    onSuccess: () => {
      setMsg('');
      refresh();
    },
    onError: (e) => toast.error(e),
  });

  const copyLink = async (aid: string, link: string) => {
    await navigator.clipboard.writeText(link);
    linkCopied.mutate(aid);
    toast.success('Link copied to clipboard');
  };

  const openDoc = async (docId: string) => {
    const r = await api<{ url: string }>(`/cr/documents/${docId}/link?mode=inline`);
    window.open(r.url, '_blank', 'noopener');
  };

  const d = q.data;
  const cur = d?.active;
  const a = cur?.assignment;
  const canInvite = active && (!a || ['rejected', 'withdrawn', 'expired', 'cancelled'].includes(a.status));
  const isActive = a && ['invited', 'awaiting_response', 'accepted'].includes(a.status);

  return (
    <Card
      id="warehouse"
      title="Warehouse / CFS coordination"
      actions={
        canInvite ? (
          <Button onClick={() => setInviteOpen(true)} disabled={!d?.inviteDeliveryAvailable}>
            Invite Warehouse / CFS
          </Button>
        ) : null
      }
    >
      {!active && <p className="text-sm text-slate-600">Create the shipment first to invite a Warehouse / CFS partner.</p>}
      {active && d && !d.inviteDeliveryAvailable && (
        <div className="mb-3">
          <Notice tone="warning">
            Email delivery is not configured, so the Warehouse / CFS cannot receive its one-time verification code.
          </Notice>
        </div>
      )}
      {active && !cur && (
        <p className="text-sm text-slate-600">
          No Warehouse / CFS assigned yet. Invite a facility to record gate-in, receiving condition, optional staging/stuffing, and digital handover via a shipment-specific magic link (no account required).
        </p>
      )}

      {cur && a && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{a.facilityName}</span>
                <Badge tone={TONE[a.status] ?? 'neutral'}>{(WAREHOUSE_ASSIGNMENT_STATUSES as Record<string, string>)[a.status] ?? a.status}</Badge>
                {cur.invitation?.state && <Badge tone="info">{INV_STATE[cur.invitation.state] ?? cur.invitation.state}</Badge>}
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Contact: {a.contactName} ({a.email}{a.mobile ? `, ${a.mobile}` : ''}) · {warehouseResponsibilityLabel(a.responsibility)} · Stuffing: {a.stuffingLocation.toUpperCase()}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Address: {a.facilityAddress}
                {a.expectedArrivalDate ? ` · Expected arrival: ${a.expectedArrivalDate}` : ''}
                {a.expectedPackages != null ? ` · Expected packages: ${a.expectedPackages}` : ''}
              </p>
              {a.responseNote && <p className="mt-1 text-xs text-slate-700">Partner note: {a.responseNote}</p>}
              {a.closedReason && <p className="mt-1 text-xs text-slate-600">Withdrawn: {a.closedReason}</p>}
            </div>
            {isActive && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" loading={reissue.isPending} onClick={() => reissue.mutate(a.id)}>
                  Reissue link
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setWithdrawOpen(true)}>
                  Revoke &amp; withdraw
                </Button>
              </div>
            )}
          </div>

          {generatedLink && (
            <Notice tone="info" title="Share this shipment-specific Warehouse / CFS link">
              <p className="mb-2 text-xs">Only the invited email ({a.email}) can unlock this link with a 6-digit one-time code.</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 truncate rounded bg-white px-2 py-1 text-xs">{generatedLink}</code>
                <Button size="sm" onClick={() => void copyLink(a.id, generatedLink)}>
                  Copy link
                </Button>
              </div>
            </Notice>
          )}

          {cur.milestones.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Warehouse &amp; CFS updates ({cur.milestones.length})</p>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {cur.milestones.map((m) => (
                  <li key={m.id} className="px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">{warehouseMilestoneLabel(m.type)}</span>
                      <span className="text-xs text-slate-500">Occurred {fmtDateTime(m.occurredAt)} · {m.recordedByName}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {[
                        m.packagesConfirmed != null ? `${m.packagesConfirmed} packages` : null,
                        m.discrepancyCount != null ? `Discrepancy: ${m.discrepancyCount}` : null,
                        m.condition ? `Condition: ${m.condition.replace('_', ' ')}` : null,
                        m.containerNo ? `Container: ${m.containerNo}` : null,
                        m.sealNo ? `Seal: ${m.sealNo}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {m.remarks && <p className="mt-1 text-xs text-slate-700">{m.remarks}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {cur.handovers.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Digital handovers</p>
              <ul className="space-y-2">
                {cur.handovers.map((h) => (
                  <li key={h.id} className="rounded-md border border-slate-200 p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">
                        Handover to {h.receiverName}{h.receiverOrg ? ` (${h.receiverOrg})` : ''}
                      </span>
                      <Badge tone={TONE[h.ackStatus] ?? 'neutral'}>{h.ackStatus}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      {fmtDateTime(h.handedAt)}
                      {h.packages != null ? ` · ${h.packages} packages` : ''}
                      {h.condition ? ` · ${h.condition}` : ''}
                      {h.containerNo ? ` · Container ${h.containerNo}` : ''}
                      {h.sealNo ? ` · Seal ${h.sealNo}` : ''}
                    </p>
                    {h.remarks && <p className="mt-1 text-xs text-slate-700">{h.remarks}</p>}
                    {h.ackNote && <p className="mt-1 text-xs text-slate-600">Response note ({h.ackByName}): {h.ackNote}</p>}
                    {h.ackStatus === 'awaiting' && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button size="sm" onClick={() => ack.mutate({ aid: a.id, hid: h.id, decision: 'acknowledge' })} loading={ack.isPending}>
                          Acknowledge handover
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setAckTarget({ id: h.id, decision: 'dispute' })}>
                          Dispute
                        </Button>
                      </div>
                    )}
                    {h.ackStatus === 'disputed' && (
                      <div className="mt-2">
                        <Button size="sm" variant="secondary" onClick={() => setAckTarget({ id: h.id, decision: 'resolve' })}>
                          Mark dispute resolved
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {cur.documents.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-500 uppercase">Warehouse &amp; shared documents ({cur.documents.length})</p>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {cur.documents.map((doc) => (
                  <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div>
                      <span className="font-medium text-slate-900">{doc.title}</span> <span className="text-slate-500">(v{doc.version}) · {fmtBytes(doc.sizeBytes)} · {doc.uploaderName}</span>
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => void openDoc(doc.id)}>
                      View
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {isActive && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (msg.trim()) sendMsg.mutate(a.id);
              }}
            >
              <Input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Message Warehouse / CFS…" className="flex-1" />
              <Button type="submit" variant="secondary" loading={sendMsg.isPending}>
                Send
              </Button>
            </form>
          )}
        </div>
      )}

      {inviteOpen && (
        <InviteWarehouseModal
          shipmentId={shipmentId}
          defaultAddress={dispatchPlace ?? ''}
          onClose={() => setInviteOpen(false)}
          onInvited={(link) => {
            setInviteOpen(false);
            setGeneratedLink(link);
            refresh();
          }}
        />
      )}

      {withdrawOpen && a && (
        <Modal open={withdrawOpen} title="Revoke & withdraw Warehouse / CFS access" onClose={() => setWithdrawOpen(false)}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">Existing invitation links and active sessions for {a.facilityName} will stop working immediately.</p>
            <Field label="Reason" required>
              {(id) => <Textarea id={id} value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} placeholder="e.g. Changed CFS facility" />}
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setWithdrawOpen(false)}>Cancel</Button>
              <Button variant="danger" loading={withdraw.isPending} disabled={withdrawReason.trim().length < 3} onClick={() => withdraw.mutate(a.id)}>
                Revoke access
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {ackTarget && a && (
        <Modal open={!!ackTarget} title={ackTarget.decision === 'dispute' ? 'Dispute handover' : 'Resolve handover dispute'} onClose={() => setAckTarget(null)}>
          <div className="space-y-3">
            <Field label="Note" required>
              {(id) => <Textarea id={id} value={ackNote} onChange={(e) => setAckNote(e.target.value)} placeholder="Describe package discrepancy, damage, or how it was resolved" />}
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setAckTarget(null)}>Cancel</Button>
              <Button
                loading={ack.isPending}
                disabled={ackNote.trim().length < 3}
                onClick={() => ack.mutate({ aid: a.id, hid: ackTarget.id, decision: ackTarget.decision, note: ackNote })}
              >
                Confirm
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function InviteWarehouseModal({ shipmentId, defaultAddress, onClose, onInvited }: { shipmentId: string; defaultAddress: string; onClose: () => void; onInvited: (link: string) => void }) {
  const toast = useToast();
  const [facilityName, setFacilityName] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [facilityAddress, setFacilityAddress] = useState(defaultAddress);
  const [expectedArrivalDate, setExpectedArrivalDate] = useState('');
  const [expectedPackages, setExpectedPackages] = useState('');
  const [responsibility, setResponsibility] = useState('both');
  const [stuffingLocation, setStuffingLocation] = useState('cfs');
  const [handlingInstructions, setHandlingInstructions] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const m = useMutation({
    mutationFn: () =>
      api<{ inviteLink: string }>(`/cr/shipments/${shipmentId}/warehouse`, {
        method: 'POST',
        body: {
          facilityName,
          contactName,
          email,
          mobile: mobile || null,
          facilityAddress,
          expectedArrivalDate: expectedArrivalDate || null,
          expectedPackages: expectedPackages ? Number(expectedPackages) : null,
          responsibility,
          stuffingLocation,
          handlingInstructions: handlingInstructions || null,
          deliveryMode: 'email',
        },
      }),
    onSuccess: (r) => {
      toast.success('Warehouse / CFS invited');
      onInvited(r.inviteLink);
    },
    onError: (e) => setErr(errorMessage(e)),
  });

  return (
    <Modal open title="Invite Warehouse / CFS" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setErr(null);
          m.mutate();
        }}
      >
        {err && <Notice tone="danger">{err}</Notice>}
        <Field label="Warehouse / CFS name" required>{(id) => <Input id={id} value={facilityName} onChange={(e) => setFacilityName(e.target.value)} required />}</Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Contact person" required>{(id) => <Input id={id} value={contactName} onChange={(e) => setContactName(e.target.value)} required />}</Field>
          <Field label="Email" required>{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />}</Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Phone">{(id) => <Input id={id} value={mobile} onChange={(e) => setMobile(e.target.value)} />}</Field>
          <Field label="Expected arrival date">{(id) => <Input id={id} type="date" value={expectedArrivalDate} onChange={(e) => setExpectedArrivalDate(e.target.value)} />}</Field>
        </div>
        <Field label="Facility address" required>{(id) => <Input id={id} value={facilityAddress} onChange={(e) => setFacilityAddress(e.target.value)} required />}</Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Expected packages">{(id) => <Input id={id} type="number" min={1} value={expectedPackages} onChange={(e) => setExpectedPackages(e.target.value)} />}</Field>
          <Field label="Responsibility">
            {(id) => (
              <Select id={id} value={responsibility} onChange={(e) => setResponsibility(e.target.value)}>
                {WAREHOUSE_RESPONSIBILITIES.map((r) => (
                  <option key={r.id} value={r.id}>{r.label}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Stuffing location">
            {(id) => (
              <Select id={id} value={stuffingLocation} onChange={(e) => setStuffingLocation(e.target.value)}>
                <option value="cfs">CFS stuffing</option>
                <option value="factory">Factory stuffing</option>
                <option value="not_applicable">Not applicable</option>
              </Select>
            )}
          </Field>
        </div>
        <Field label="Handling instructions">{(id) => <Textarea id={id} value={handlingInstructions} onChange={(e) => setHandlingInstructions(e.target.value)} />}</Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={m.isPending}>Generate &amp; email link</Button>
        </div>
      </form>
    </Modal>
  );
}
