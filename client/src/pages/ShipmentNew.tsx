import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { api, errorMessage } from '@/lib/api';
import { CONTAINER_TYPES, INCOTERMS, MILESTONE_TEMPLATES, opt, roleLabel, type Mode } from '@/lib/meta';
import { Button, Card, ErrorBox, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';

export function ShipmentNewPage() {
  const { org } = useAuth();
  const navigate = useNavigate();
  const [f, setF] = useState({
    title: '',
    external_ref: '',
    mode: 'sea' as Mode,
    incoterm: 'FOB',
    cargo_type: 'general',
    commodity: '',
    hs_code: '',
    gross_weight_kg: '',
    volume_cbm: '',
    packages: '',
    container_type: '',
    container_count: '',
    cargo_value: '',
    currency: 'USD',
    origin_city: org?.city ?? '',
    origin_port: '',
    destination_port: '',
    destination_country: '',
    consignee: '',
    ready_date: '',
    notes: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f)) if (v !== '') body[k] = v;
      if (f.ready_date) body.ready_date = new Date(f.ready_date).toISOString();
      const s = await api<{ id: string }>('/shipments', { body });
      navigate(`/shipments/${s.id}?tab=partners`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        back={<Link to="/shipments" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ArrowLeft className="size-3" /> Shipments</Link>}
        title="New shipment"
        subtitle="Enter the details once - every partner works from the same record"
      />
      <form onSubmit={submit} className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="space-y-5">
          <ErrorBox error={error} />
          <Card title="Shipment">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Title" className="sm:col-span-2"><Input required minLength={3} placeholder="e.g. Cotton T-shirts for Nordic Apparel" value={f.title} onChange={set('title')} /></Field>
              <Field label="Your reference (PO / invoice)"><Input value={f.external_ref} onChange={set('external_ref')} /></Field>
              <Field label="Mode"><Select options={opt.modes} value={f.mode} onChange={set('mode')} /></Field>
              <Field label="Incoterm"><Select options={INCOTERMS} value={f.incoterm} onChange={set('incoterm')} /></Field>
              <Field label="Cargo ready date"><Input type="date" value={f.ready_date} onChange={set('ready_date')} /></Field>
              <Field label="Consignee / buyer" className="sm:col-span-3"><Input value={f.consignee} onChange={set('consignee')} /></Field>
            </div>
          </Card>
          <Card title="Cargo">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Cargo type"><Select options={opt.cargo} value={f.cargo_type} onChange={set('cargo_type')} /></Field>
              <Field label="Commodity"><Input value={f.commodity} onChange={set('commodity')} /></Field>
              <Field label="HS code"><Input value={f.hs_code} onChange={set('hs_code')} /></Field>
              <Field label="Gross weight (kg)"><Input type="number" min={0} value={f.gross_weight_kg} onChange={set('gross_weight_kg')} /></Field>
              <Field label="Volume (CBM)"><Input type="number" min={0} step="0.1" value={f.volume_cbm} onChange={set('volume_cbm')} /></Field>
              <Field label="Packages"><Input type="number" min={0} value={f.packages} onChange={set('packages')} /></Field>
              <Field label="Equipment"><Select options={CONTAINER_TYPES} placeholder="-" value={f.container_type} onChange={set('container_type')} /></Field>
              <Field label="Containers / trucks"><Input type="number" min={0} value={f.container_count} onChange={set('container_count')} /></Field>
              <div className="grid grid-cols-[1fr_80px] gap-2">
                <Field label="Invoice value"><Input type="number" min={0} value={f.cargo_value} onChange={set('cargo_value')} /></Field>
                <Field label="Ccy"><Input maxLength={3} value={f.currency} onChange={(e) => setF((x) => ({ ...x, currency: e.target.value.toUpperCase() }))} /></Field>
              </div>
            </div>
          </Card>
          <Card title="Route">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Origin city"><Select options={opt.cities} placeholder="Select" value={f.origin_city} onChange={set('origin_city')} /></Field>
              <Field label="Port of loading / border"><Select options={opt.ports} placeholder="Select" value={f.origin_port} onChange={set('origin_port')} /></Field>
              <Field label="Destination country"><Select options={opt.countries} placeholder="Select" value={f.destination_country} onChange={set('destination_country')} /></Field>
              <Field label="Destination port (UN/LOCODE)"><Input placeholder="e.g. DEHAM" value={f.destination_port} onChange={set('destination_port')} /></Field>
              <Field label="Notes" className="sm:col-span-2"><Textarea value={f.notes} onChange={set('notes')} /></Field>
            </div>
          </Card>
          <div className="flex justify-end"><Button type="submit" loading={busy}>Create shipment</Button></div>
        </div>
        <Card title="Milestone plan" className="h-fit">
          <p className="mb-3 text-xs text-slate-500">These milestones are created automatically, with planned dates from the cargo ready date. Each is owned by a partner role.</p>
          <ol className="space-y-2">
            {MILESTONE_TEMPLATES[f.mode].map((m, i) => (
              <li key={m.code} className="flex gap-2 text-sm">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] text-slate-500">{i + 1}</span>
                <span>
                  {m.label}
                  <span className="block text-xs text-slate-400">{roleLabel(m.owner)} · day {m.offsetDays >= 0 ? '+' : ''}{m.offsetDays}</span>
                </span>
              </li>
            ))}
          </ol>
        </Card>
      </form>
    </>
  );
}
