import { useEffect, useState } from 'react';
import { BadgeCheck, Plus } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage } from '@/lib/api';
import { CARGO_TYPES, CERTIFICATIONS, INDIAN_PORTS, INDIAN_STATES, MODES, SERVICE_CATEGORIES, TRADE_LANES, opt } from '@/lib/meta';
import { timeAgo } from '@/lib/format';
import type { ProviderProfile } from '@/lib/types';
import { Button, Card, ChipSelect, ErrorBox, Field, Input, Modal, PageHeader, Select, StatusBadge, Textarea } from '@/components/ui';

export function SettingsPage() {
  const { org, refresh, isProvider } = useAuth();
  const [f, setF] = useState<Record<string, string>>({});
  const [p, setP] = useState<Partial<ProviderProfile>>({});
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!org) return;
    setF({
      name: org.name ?? '',
      legal_name: org.legal_name ?? '',
      gstin: org.gstin ?? '',
      iec: org.iec ?? '',
      email: org.email ?? '',
      phone: org.phone ?? '',
      website: org.website ?? '',
      address: org.address ?? '',
      city: org.city ?? '',
      state: org.state ?? '',
      description: org.description ?? '',
    });
    if (org.profile) setP(org.profile);
  }, [org]);
  if (!org) return null;
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const asOpts = (xs: readonly string[]) => xs.map((x) => ({ id: x, label: x }));

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const body: Record<string, unknown> = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v]));
      body.name = f.name;
      if (isProvider) {
        body.profile = {
          categories: p.categories,
          modes: p.modes,
          trade_lanes: p.trade_lanes,
          cargo_types: p.cargo_types,
          ports: p.ports,
          service_states: p.service_states,
          certifications: p.certifications,
          years_in_business: p.years_in_business ? Number(p.years_in_business) : null,
          fleet_size: p.fleet_size ? Number(p.fleet_size) : null,
          warehouse_sqft: p.warehouse_sqft ? Number(p.warehouse_sqft) : null,
          avg_response_hours: p.avg_response_hours ? Number(p.avg_response_hours) : undefined,
        };
      }
      await api('/orgs/me', { method: 'PATCH', body });
      await refresh();
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Settings" subtitle="Your organisation profile is what partners and exporters see in the directory" actions={<Button loading={busy} onClick={save}>Save changes</Button>} />
      <ErrorBox error={error} />
      {saved && <div className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Saved.</div>}
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Organisation">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Display name"><Input value={f.name ?? ''} onChange={set('name')} /></Field>
              <Field label="Legal name"><Input value={f.legal_name ?? ''} onChange={set('legal_name')} /></Field>
              <Field label="GSTIN"><Input value={f.gstin ?? ''} onChange={set('gstin')} /></Field>
              <Field label="IEC"><Input value={f.iec ?? ''} onChange={set('iec')} /></Field>
              <Field label="Email"><Input type="email" value={f.email ?? ''} onChange={set('email')} /></Field>
              <Field label="Phone"><Input value={f.phone ?? ''} onChange={set('phone')} /></Field>
              <Field label="City"><Select options={opt.cities} placeholder="Select" value={f.city ?? ''} onChange={set('city')} /></Field>
              <Field label="State"><Select options={opt.states} placeholder="Select" value={f.state ?? ''} onChange={set('state')} /></Field>
              <Field label="Website"><Input value={f.website ?? ''} onChange={set('website')} /></Field>
              <Field label="Address"><Input value={f.address ?? ''} onChange={set('address')} /></Field>
              <Field label="About" className="sm:col-span-2"><Textarea value={f.description ?? ''} onChange={set('description')} /></Field>
            </div>
          </Card>
          {isProvider && (
            <Card title="Service capabilities" action={<span className="text-xs text-slate-400">Used by Smart Match</span>}>
              <div className="space-y-4">
                <Field label="Services"><ChipSelect options={SERVICE_CATEGORIES} value={p.categories ?? []} onChange={(v) => setP((x) => ({ ...x, categories: v }))} /></Field>
                <Field label="Modes"><ChipSelect options={MODES} value={p.modes ?? []} onChange={(v) => setP((x) => ({ ...x, modes: v }))} /></Field>
                <Field label="Trade lanes"><ChipSelect options={TRADE_LANES} value={p.trade_lanes ?? []} onChange={(v) => setP((x) => ({ ...x, trade_lanes: v }))} /></Field>
                <Field label="Cargo handled"><ChipSelect options={CARGO_TYPES} value={p.cargo_types ?? []} onChange={(v) => setP((x) => ({ ...x, cargo_types: v }))} /></Field>
                <Field label="Ports & ICDs"><ChipSelect options={INDIAN_PORTS.map((x) => ({ id: x.code, label: x.name }))} value={p.ports ?? []} onChange={(v) => setP((x) => ({ ...x, ports: v }))} /></Field>
                <Field label="States served"><ChipSelect options={asOpts(INDIAN_STATES)} value={p.service_states ?? []} onChange={(v) => setP((x) => ({ ...x, service_states: v }))} /></Field>
                <Field label="Certifications & licences"><ChipSelect options={asOpts(CERTIFICATIONS)} value={p.certifications ?? []} onChange={(v) => setP((x) => ({ ...x, certifications: v }))} /></Field>
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label="Years in business"><Input type="number" value={p.years_in_business ?? ''} onChange={(e) => setP((x) => ({ ...x, years_in_business: e.target.value as unknown as number }))} /></Field>
                  <Field label="Fleet size"><Input type="number" value={p.fleet_size ?? ''} onChange={(e) => setP((x) => ({ ...x, fleet_size: e.target.value as unknown as number }))} /></Field>
                  <Field label="Warehouse sq ft"><Input type="number" value={p.warehouse_sqft ?? ''} onChange={(e) => setP((x) => ({ ...x, warehouse_sqft: e.target.value as unknown as number }))} /></Field>
                  <Field label="Typical reply (h)"><Input type="number" value={p.avg_response_hours ?? ''} onChange={(e) => setP((x) => ({ ...x, avg_response_hours: e.target.value as unknown as number }))} /></Field>
                </div>
              </div>
            </Card>
          )}
        </div>
        <div className="space-y-5">
          <Verification />
          <Team />
        </div>
      </div>
    </>
  );
}

function Verification() {
  const { org, refresh } = useAuth();
  const [error, setError] = useState<string | null>(null);
  if (!org || org.type === 'admin') return null;
  return (
    <Card title={<span className="flex items-center gap-1.5"><BadgeCheck className="size-4 text-brand-600" /> Verification</span>}>
      <div className="mb-2"><StatusBadge status={org.verification_status} /></div>
      <p className="text-sm text-slate-600">
        {org.verification_status === 'verified'
          ? 'Your organisation is verified. A badge is shown in the directory, and verified partners rank higher in Smart Match.'
          : org.verification_status === 'pending'
            ? 'Your documents are under review by the platform team.'
            : 'Get verified to earn the trust badge. Add your GSTIN/IEC first.'}
      </p>
      <ErrorBox error={error} />
      {(org.verification_status === 'unverified' || org.verification_status === 'rejected') && (
        <Button className="mt-3" size="sm" onClick={async () => { try { await api('/orgs/me/verification', { method: 'POST' }); await refresh(); } catch (e) { setError(errorMessage(e)); } }}>
          Request verification
        </Button>
      )}
    </Card>
  );
}

function Team() {
  const { user } = useAuth();
  const { data, reload } = useApi<{ id: string; name: string; email: string; role: string; title: string | null; last_login_at: string | null }[]>('/orgs/me/team');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', email: '', password: '', title: '' });
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="Team" action={user?.role === 'owner' && <Button size="sm" variant="secondary" icon={<Plus className="size-3.5" />} onClick={() => setOpen(true)}>Add</Button>} bodyClass="p-0">
      <ul className="divide-y divide-slate-100">
        {data?.map((u) => (
          <li key={u.id} className="px-4 py-2.5">
            <div className="text-sm font-medium">{u.name} <span className="text-xs font-normal text-slate-400">{u.role}</span></div>
            <div className="text-xs text-slate-500">{u.email}{u.last_login_at && ` · active ${timeAgo(u.last_login_at)}`}</div>
          </li>
        ))}
      </ul>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Add team member"
        footer={<Button onClick={async () => { try { await api('/orgs/me/team', { body: f }); setOpen(false); reload(); } catch (e) { setError(errorMessage(e)); } }}>Add member</Button>}
      >
        <div className="space-y-3">
          <ErrorBox error={error} />
          <Field label="Name"><Input value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} /></Field>
          <Field label="Email"><Input type="email" value={f.email} onChange={(e) => setF((x) => ({ ...x, email: e.target.value }))} /></Field>
          <Field label="Title"><Input value={f.title} onChange={(e) => setF((x) => ({ ...x, title: e.target.value }))} /></Field>
          <Field label="Temporary password" hint="Share it securely; at least 8 characters"><Input value={f.password} onChange={(e) => setF((x) => ({ ...x, password: e.target.value }))} /></Field>
        </div>
      </Modal>
    </Card>
  );
}
