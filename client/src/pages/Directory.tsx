import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FileStack, MessageSquare, Search, Sparkles } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage } from '@/lib/api';
import { opt } from '@/lib/meta';
import type { DirectoryEntry, MatchResult } from '@/lib/types';
import { Button, Card, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, Tabs } from '@/components/ui';
import { ProviderCard } from '@/components/ProviderCard';

export function useStartChat() {
  const navigate = useNavigate();
  return async (orgId: string) => {
    const { conversationId } = await api<{ conversationId: string }>('/conversations/direct', { body: { org_id: orgId } });
    navigate(`/messages?c=${conversationId}`);
  };
}

export function DirectoryPage() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<'browse' | 'match'>(params.get('tab') === 'match' ? 'match' : 'browse');
  return (
    <>
      <PageHeader title="Partner directory" subtitle="Verified freight forwarders, customs brokers, transporters, carriers, warehouses and more" />
      <Tabs
        tabs={[
          { id: 'browse', label: <span className="flex items-center gap-1.5"><Search className="size-4" /> Browse & filter</span> },
          { id: 'match', label: <span className="flex items-center gap-1.5"><Sparkles className="size-4" /> Smart Match</span> },
        ]}
        value={tab}
        onChange={(t) => {
          setTab(t);
          setParams(t === 'match' ? { tab: 'match' } : {});
        }}
      />
      <div className="mt-5">{tab === 'browse' ? <Browse /> : <SmartMatch />}</div>
    </>
  );
}

function ProviderActions({ p }: { p: DirectoryEntry }) {
  const { isExporter, org } = useAuth();
  const navigate = useNavigate();
  const chat = useStartChat();
  if (p.id === org?.id) return null;
  return (
    <>
      {isExporter && (
        <Button size="sm" icon={<FileStack className="size-3.5" />} onClick={(e) => { e.stopPropagation(); navigate(`/requests/new?provider=${p.id}&category=${p.profile.categories[0]}`); }}>
          Request quote
        </Button>
      )}
      <Button size="sm" variant="secondary" icon={<MessageSquare className="size-3.5" />} onClick={(e) => { e.stopPropagation(); void chat(p.id); }}>
        Message
      </Button>
    </>
  );
}

function Browse() {
  const [f, setF] = useState({ q: '', category: '', state: '', lane: '', cargo: '', mode: '', port: '', verified: '', sort: 'rating' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const { data, loading, error } = useApi<DirectoryEntry[]>(`/providers?${qs}`);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  return (
    <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
      <Card title="Filters" className="h-fit">
        <div className="space-y-3">
          <Field label="Search">
            <Input placeholder="Name, city, keyword" value={f.q} onChange={set('q')} />
          </Field>
          <Field label="Service">
            <Select options={opt.categories} placeholder="All services" value={f.category} onChange={set('category')} />
          </Field>
          <Field label="State served">
            <Select options={opt.states} placeholder="Any" value={f.state} onChange={set('state')} />
          </Field>
          <Field label="Port / ICD">
            <Select options={opt.ports} placeholder="Any" value={f.port} onChange={set('port')} />
          </Field>
          <Field label="Trade lane">
            <Select options={opt.lanes} placeholder="Any" value={f.lane} onChange={set('lane')} />
          </Field>
          <Field label="Cargo type">
            <Select options={opt.cargo} placeholder="Any" value={f.cargo} onChange={set('cargo')} />
          </Field>
          <Field label="Mode">
            <Select options={opt.modes} placeholder="Any" value={f.mode} onChange={set('mode')} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.verified === 'true'} onChange={(e) => setF((x) => ({ ...x, verified: e.target.checked ? 'true' : '' }))} />
            Verified only
          </label>
          <Field label="Sort by">
            <Select
              options={[
                { value: 'rating', label: 'Best rated' },
                { value: 'jobs', label: 'Most experienced' },
                { value: 'response', label: 'Fastest response' },
                { value: 'name', label: 'Name' },
              ]}
              value={f.sort}
              onChange={set('sort')}
            />
          </Field>
        </div>
      </Card>
      <div>
        <ErrorBox error={error} />
        {loading && !data ? (
          <Spinner />
        ) : data?.length ? (
          <>
            <div className="mb-3 text-sm text-slate-500">{data.length} providers</div>
            <div className="grid gap-3 md:grid-cols-2">
              {data.map((p) => (
                <ProviderCard key={p.id} p={p} actions={<ProviderActions p={p} />} />
              ))}
            </div>
          </>
        ) : (
          <Empty title="No providers match these filters" />
        )}
      </div>
    </div>
  );
}

function SmartMatch() {
  const { org } = useAuth();
  const [c, setC] = useState({ category: 'freight_forwarder', mode: 'sea', originCity: org?.city ?? '', originPort: '', destinationCountry: '', cargoType: 'general', verifiedOnly: false });
  const [result, setResult] = useState<{ results: MatchResult[]; criteria: { tradeLane: string | null } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof c) => (e: { target: { value: string } }) => setC((x) => ({ ...x, [k]: e.target.value }));

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== ''));
      setResult(await api('/match', { body: { ...body, limit: 12 } }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
      <Card title="Describe your shipment" className="h-fit">
        <div className="space-y-3">
          <Field label="Service needed">
            <Select options={opt.categories} value={c.category} onChange={set('category')} />
          </Field>
          <Field label="Mode">
            <Select options={opt.modes} placeholder="Any" value={c.mode} onChange={set('mode')} />
          </Field>
          <Field label="Cargo origin (city)">
            <Select options={opt.cities} placeholder="Any" value={c.originCity} onChange={set('originCity')} />
          </Field>
          <Field label="Port of loading">
            <Select options={opt.ports} placeholder="Any" value={c.originPort} onChange={set('originPort')} />
          </Field>
          <Field label="Destination country">
            <Select options={opt.countries} placeholder="Any" value={c.destinationCountry} onChange={set('destinationCountry')} />
          </Field>
          <Field label="Cargo type">
            <Select options={opt.cargo} value={c.cargoType} onChange={set('cargoType')} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={c.verifiedOnly} onChange={(e) => setC((x) => ({ ...x, verifiedOnly: e.target.checked }))} />
            Verified providers only
          </label>
          <Button className="w-full" icon={<Sparkles className="size-4" />} loading={busy} onClick={run}>
            Find best partners
          </Button>
        </div>
      </Card>
      <div>
        <ErrorBox error={error} />
        {!result ? (
          <Card>
            <Empty
              icon={<Sparkles className="size-8" />}
              title="Get ranked partner recommendations"
              body="Smart Match scores every provider on service fit, distance to your cargo, trade-lane experience, cargo capability, track record, verification and how often exporters like you chose them, and explains every score."
            />
          </Card>
        ) : result.results.length ? (
          <>
            <div className="mb-3 text-sm text-slate-500">Top {result.results.length} matches{result.criteria.tradeLane ? ` · lane: ${result.criteria.tradeLane.replace('_', ' ')}` : ''}</div>
            <div className="grid gap-3 md:grid-cols-2">
              {result.results.map((m) => (
                <ProviderCard key={m.provider.id} p={m.provider} match={m} actions={<ProviderActions p={m.provider} />} />
              ))}
            </div>
          </>
        ) : (
          <Empty title="No providers offer this service yet" />
        )}
      </div>
    </div>
  );
}
