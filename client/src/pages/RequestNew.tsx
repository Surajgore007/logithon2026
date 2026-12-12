import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage } from '@/lib/api';
import { CONTAINER_TYPES, opt } from '@/lib/meta';
import type { MatchResult, Shipment } from '@/lib/types';
import { Button, Card, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { ProviderCard } from '@/components/ProviderCard';

export function RequestNewPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { data: shipments } = useApi<Shipment[]>('/shipments?role=owner&status=active');
  const [f, setF] = useState({
    category: params.get('category') ?? 'freight_forwarder',
    title: '',
    description: '',
    shipment_id: params.get('shipment') ?? '',
    mode: 'sea',
    cargo_type: 'general',
    commodity: '',
    origin_city: '',
    origin_port: '',
    destination_port: '',
    destination_country: '',
    gross_weight_kg: '',
    volume_cbm: '',
    container_type: '',
    container_count: '',
    needed_by: '',
    visibility: 'invited',
  });
  const [selected, setSelected] = useState<string[]>(params.get('provider') ? [params.get('provider')!] : []);
  const [matches, setMatches] = useState<MatchResult[] | null>(null);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  // Prefill from a linked shipment.
  useEffect(() => {
    const s = shipments?.find((x) => x.id === f.shipment_id);
    if (!s) return;
    setF((x) => ({
      ...x,
      mode: s.mode,
      cargo_type: s.cargo_type,
      commodity: s.commodity ?? '',
      origin_city: s.origin_city ?? '',
      origin_port: s.origin_port ?? '',
      destination_port: s.destination_port ?? '',
      destination_country: s.destination_country ?? '',
      gross_weight_kg: s.gross_weight_kg ? String(s.gross_weight_kg) : '',
      volume_cbm: s.volume_cbm ? String(s.volume_cbm) : '',
      container_type: s.container_type ?? '',
      container_count: s.container_count ? String(s.container_count) : '',
      title: x.title || `${opt.categories.find((c) => c.value === x.category)?.label} for ${s.ref}`,
    }));
  }, [f.shipment_id, shipments]);

  // Live Smart Match as the criteria change.
  useEffect(() => {
    const t = setTimeout(async () => {
      setMatching(true);
      try {
        const body = {
          category: f.category,
          mode: f.mode || null,
          originCity: f.origin_city || null,
          originPort: f.origin_port || null,
          destinationCountry: f.destination_country || null,
          cargoType: f.cargo_type || null,
          limit: 8,
        };
        const r = await api<{ results: MatchResult[] }>('/match', { body });
        setMatches(r.results);
      } catch {
        setMatches([]);
      } finally {
        setMatching(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [f.category, f.mode, f.origin_city, f.origin_port, f.destination_country, f.cargo_type]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f)) if (v !== '') body[k] = v;
      if (f.needed_by) body.needed_by = new Date(f.needed_by).toISOString();
      body.invite_provider_ids = selected;
      const r = await api<{ request: { id: string } }>('/requests', { body });
      navigate(`/requests/${r.request.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <>
      <PageHeader
        back={<Link to="/requests" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ArrowLeft className="size-3" /> Requests</Link>}
        title="Request a logistics service"
        subtitle="Describe what you need; pick providers from Smart Match recommendations or open it to all matching providers"
      />
      <form onSubmit={submit} className="grid gap-5 lg:grid-cols-[1fr_420px]">
        <div className="space-y-5">
          <ErrorBox error={error} />
          <Card title="What do you need?">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Service">
                <Select options={opt.categories} value={f.category} onChange={set('category')} />
              </Field>
              <Field label="Link to shipment (optional)" hint="Fields are prefilled; the winner joins that shipment">
                <Select options={(shipments ?? []).map((s) => ({ value: s.id, label: `${s.ref} · ${s.title}` }))} placeholder="- New shipment on award -" value={f.shipment_id} onChange={set('shipment_id')} />
              </Field>
              <Field label="Title" className="sm:col-span-2">
                <Input required minLength={3} placeholder="e.g. FCL 40HC Chennai → Hamburg, cotton garments" value={f.title} onChange={set('title')} />
              </Field>
              <Field label="Details for providers" className="sm:col-span-2">
                <Textarea placeholder="Pickup address, special handling, free time needed, payment terms…" value={f.description} onChange={set('description')} />
              </Field>
            </div>
          </Card>
          <Card title="Cargo & route">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Mode"><Select options={opt.modes} value={f.mode} onChange={set('mode')} /></Field>
              <Field label="Cargo type"><Select options={opt.cargo} value={f.cargo_type} onChange={set('cargo_type')} /></Field>
              <Field label="Commodity"><Input value={f.commodity} onChange={set('commodity')} /></Field>
              <Field label="Origin city"><Select options={opt.cities} placeholder="Select" value={f.origin_city} onChange={set('origin_city')} /></Field>
              <Field label="Port of loading"><Select options={opt.ports} placeholder="Select" value={f.origin_port} onChange={set('origin_port')} /></Field>
              <Field label="Destination country"><Select options={opt.countries} placeholder="Select" value={f.destination_country} onChange={set('destination_country')} /></Field>
              <Field label="Destination port"><Input placeholder="e.g. DEHAM" value={f.destination_port} onChange={set('destination_port')} /></Field>
              <Field label="Gross weight (kg)"><Input type="number" min={0} value={f.gross_weight_kg} onChange={set('gross_weight_kg')} /></Field>
              <Field label="Volume (CBM)"><Input type="number" min={0} step="0.1" value={f.volume_cbm} onChange={set('volume_cbm')} /></Field>
              <Field label="Equipment"><Select options={CONTAINER_TYPES} placeholder="-" value={f.container_type} onChange={set('container_type')} /></Field>
              <Field label="Containers / trucks"><Input type="number" min={0} value={f.container_count} onChange={set('container_count')} /></Field>
              <Field label="Needed by"><Input type="date" value={f.needed_by} onChange={set('needed_by')} /></Field>
            </div>
          </Card>
          <Card title="Who can quote?">
            <div className="space-y-2 text-sm">
              <label className="flex items-start gap-2">
                <input type="radio" className="mt-1" checked={f.visibility === 'invited'} onChange={() => setF((x) => ({ ...x, visibility: 'invited' }))} />
                <span><b>Invited providers only</b> <span className="text-slate-500">- the {selected.length} provider(s) you select</span></span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" className="mt-1" checked={f.visibility === 'open'} onChange={() => setF((x) => ({ ...x, visibility: 'open' }))} />
                <span><b>Open marketplace</b> <span className="text-slate-500">- every provider offering this service can see and quote, plus anyone you invite</span></span>
              </label>
            </div>
            <div className="mt-4 flex justify-end">
              <Button type="submit" loading={busy} disabled={f.visibility === 'invited' && !selected.length}>
                Send request{selected.length ? ` to ${selected.length} provider${selected.length > 1 ? 's' : ''}` : ''}
              </Button>
            </div>
          </Card>
        </div>
        <div>
          <div className="sticky top-0">
            <div className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
              <Sparkles className="size-4 text-brand-600" /> Smart Match recommendations
            </div>
            <p className="mb-3 text-xs text-slate-500">Ranked on location, trade lane, cargo capability, performance and trust. Click to select.</p>
            {matching && !matches ? (
              <Spinner />
            ) : matches?.length ? (
              <div className="space-y-2">
                {matches.map((m) => (
                  <ProviderCard key={m.provider.id} p={m.provider} match={m} selected={selected.includes(m.provider.id)} onSelect={() => toggle(m.provider.id)} />
                ))}
              </div>
            ) : (
              <Card><Empty title="No providers for this service yet" /></Card>
            )}
          </div>
        </div>
      </form>
    </>
  );
}
