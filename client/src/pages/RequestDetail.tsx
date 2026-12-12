import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, MessageSquare, Plus, Sparkles, Trash2, Trophy, X } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage } from '@/lib/api';
import { categoryLabel, cargoLabel, laneLabel, portLabel } from '@/lib/meta';
import { fmtDate, fmtMoney, fmtNum, isOverdue, timeAgo } from '@/lib/format';
import type { Invite, MatchResult, Quote, ServiceRequest } from '@/lib/types';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, KeyValue, Modal, PageHeader, ScoreRing, Spinner, Stars, StatusBadge, Textarea, VerifiedMark, cx } from '@/components/ui';
import { ProviderCard } from '@/components/ProviderCard';

type RequestView =
  | { role: 'exporter'; request: ServiceRequest & Extra; invites: Invite[]; quotes: Quote[] }
  | { role: 'provider'; request: ServiceRequest & Extra; myQuote: Quote | null; myInvite: (Invite & { match_reasons: string[] }) | null };
interface Extra {
  exporter: { id: string; name: string; city: string; verification_status: string };
  shipment: { id: string; ref: string; title: string; status: string } | null;
}

export function RequestDetailPage() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi<RequestView>(`/requests/${id}`, { live: (e) => e.requestId === id });
  const navigate = useNavigate();

  const openThread = async (providerOrgId?: string) => {
    const { conversationId } = await api<{ conversationId: string }>(`/requests/${id}/thread`, { body: { provider_org_id: providerOrgId } });
    navigate(`/messages?c=${conversationId}`);
  };

  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorBox error={error} />;
  const r = data.request;

  return (
    <>
      <PageHeader
        back={<Link to="/requests" className="mb-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ArrowLeft className="size-3" /> Requests</Link>}
        title={r.title}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {r.ref} · {categoryLabel(r.category)} · <StatusBadge status={r.status} />
            {r.visibility === 'open' && <Badge tone="sky">Open marketplace</Badge>}
            {data.role === 'provider' && <span>from {r.exporter.name}</span>}
          </span>
        }
        actions={
          <>
            {r.shipment && <Link to={`/shipments/${r.shipment.id}`}><Button variant="secondary">Shipment {r.shipment.ref}</Button></Link>}
            {data.role === 'provider' && <Button variant="secondary" icon={<MessageSquare className="size-4" />} onClick={() => openThread()}>Ask the exporter</Button>}
            {data.role === 'exporter' && r.status === 'open' && (
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={async () => { if (confirm('Cancel this request?')) { await api(`/requests/${id}/cancel`, { method: 'POST' }); void reload(); } }}>
                Cancel request
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {data.role === 'exporter' ? (
            <ExporterView data={data} reload={reload} openThread={openThread} />
          ) : (
            <ProviderView data={data} reload={reload} />
          )}
        </div>
        <Card title="Requirement" className="h-fit">
          <KeyValue
            items={[
              ['Mode', r.mode ?? '—'],
              ['Cargo', cargoLabel(r.cargo_type ?? 'general')],
              ['Commodity', r.commodity],
              ['Origin', r.origin_city],
              ['Port of loading', portLabel(r.origin_port)],
              ['Destination', `${r.destination_country ?? '—'}${r.destination_port ? ` (${r.destination_port})` : ''}`],
              ['Trade lane', r.trade_lane ? laneLabel(r.trade_lane) : '—'],
              ['Weight', fmtNum(r.gross_weight_kg, ' kg')],
              ['Volume', fmtNum(r.volume_cbm, ' CBM')],
              ['Equipment', r.container_type ? `${r.container_count ?? 1} × ${r.container_type}` : '—'],
              ['Needed by', <span className={cx(r.status === 'open' && isOverdue(r.needed_by) && 'text-rose-600')}>{fmtDate(r.needed_by)}</span>],
              ['Raised', timeAgo(r.created_at)],
            ]}
          />
          {r.description && <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm whitespace-pre-wrap text-slate-600">{r.description}</p>}
        </Card>
      </div>
    </>
  );
}

function ExporterView({ data, reload, openThread }: { data: Extract<RequestView, { role: 'exporter' }>; reload: () => void; openThread: (p: string) => void }) {
  const navigate = useNavigate();
  const [accepting, setAccepting] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRecs, setShowRecs] = useState(false);
  const r = data.request;
  const cheapest = Math.min(...data.quotes.filter((q) => q.status === 'submitted').map((q) => q.amount));
  const fastest = Math.min(...data.quotes.filter((q) => q.status === 'submitted' && q.transit_days).map((q) => q.transit_days!));

  const accept = async () => {
    if (!accepting) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ shipmentId: string }>(`/quotes/${accepting.id}/accept`, { method: 'POST' });
      navigate(`/shipments/${res.shipmentId}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <>
      <Card title={`Quotes (${data.quotes.length})`} bodyClass="p-0 overflow-x-auto">
        {data.quotes.length ? (
          <table className="table-base">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Price</th>
                <th>Transit</th>
                <th>Valid until</th>
                <th>Fit</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.quotes.map((q) => (
                <tr key={q.id} className={cx(q.status === 'accepted' && 'bg-emerald-50')}>
                  <td>
                    <div className="flex items-center gap-1 font-medium">
                      <Link to={`/directory/${q.provider_org_id}`} className="hover:text-brand-700">{q.provider_name}</Link>
                      <VerifiedMark verified={q.verification_status === 'verified'} />
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      {q.provider_city} <Stars rating={q.rating ?? 0} count={q.rating_count} />
                      {q.on_time_rate ? `${Math.round(q.on_time_rate * 100)}% on-time` : ''}
                    </div>
                    {q.line_items.length > 0 && (
                      <details className="mt-1 text-xs text-slate-500">
                        <summary className="cursor-pointer">{q.line_items.length} line items</summary>
                        <ul className="mt-1 space-y-0.5">
                          {q.line_items.map((li, i) => (
                            <li key={i} className="flex justify-between gap-4"><span>{li.description}</span><span>{fmtMoney(li.amount, q.currency)}</span></li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {q.terms && <div className="mt-1 text-xs text-slate-400 italic">{q.terms}</div>}
                  </td>
                  <td className="whitespace-nowrap">
                    <div className="font-semibold">{fmtMoney(q.amount, q.currency)}</div>
                    {q.amount === cheapest && data.quotes.length > 1 && <Badge tone="emerald">Lowest</Badge>}
                  </td>
                  <td className="whitespace-nowrap">
                    {q.transit_days ? `${q.transit_days} d` : '—'}
                    {q.transit_days === fastest && data.quotes.length > 1 && <div><Badge tone="sky">Fastest</Badge></div>}
                  </td>
                  <td className={cx('text-xs whitespace-nowrap', isOverdue(q.valid_until) && 'text-rose-600')}>{fmtDate(q.valid_until)}</td>
                  <td>{q.match_score ? <ScoreRing score={q.match_score} size={36} /> : '—'}</td>
                  <td className="text-right whitespace-nowrap">
                    {q.status === 'submitted' && r.status === 'open' ? (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => openThread(q.provider_org_id)} title="Message"><MessageSquare className="size-3.5" /></Button>
                        <Button size="sm" variant="success" onClick={() => setAccepting(q)}>Award</Button>
                      </div>
                    ) : (
                      <StatusBadge status={q.status} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="No quotes yet" body="Invited providers are notified instantly. You'll get an alert as soon as a quote arrives." />
        )}
      </Card>

      <Card
        title={`Invited providers (${data.invites.length})`}
        action={r.status === 'open' && <Button size="sm" variant="secondary" icon={<Plus className="size-3.5" />} onClick={() => setShowRecs(true)}>Invite more</Button>}
        bodyClass="p-0"
      >
        {data.invites.length ? (
          <ul className="divide-y divide-slate-100">
            {data.invites.map((i) => (
              <li key={i.provider_org_id} className="flex items-center gap-3 px-4 py-2.5">
                {i.match_score !== null && <ScoreRing score={i.match_score} size={34} />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-sm font-medium">{i.name} <VerifiedMark verified={i.verification_status === 'verified'} /></div>
                  <div className="truncate text-xs text-slate-500">{i.match_reasons.slice(0, 3).join(' · ') || i.city}</div>
                </div>
                <StatusBadge status={i.status} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="No providers invited" body={r.visibility === 'open' ? 'This request is open to all matching providers.' : undefined} />
        )}
      </Card>

      <Modal
        open={!!accepting}
        onClose={() => setAccepting(null)}
        title="Award this quote?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAccepting(null)}>Cancel</Button>
            <Button variant="success" loading={busy} icon={<Trophy className="size-4" />} onClick={accept}>Award & start collaborating</Button>
          </>
        }
      >
        <ErrorBox error={error} />
        {accepting && (
          <div className="space-y-3 text-sm">
            <p>
              Award <b>{r.ref}</b> to <b>{accepting.provider_name}</b> for <b>{fmtMoney(accepting.amount, accepting.currency)}</b>.
            </p>
            <ul className="space-y-1 text-slate-600">
              <li className="flex gap-1.5"><CheckCircle2 className="size-4 text-brand-600" /> {r.shipment ? `${accepting.provider_name} joins shipment ${r.shipment.ref}` : 'A shipment workspace is created from this request'}</li>
              <li className="flex gap-1.5"><CheckCircle2 className="size-4 text-brand-600" /> Their milestones are assigned to them as tasks with due dates</li>
              <li className="flex gap-1.5"><X className="size-4 text-slate-400" /> Other quotes are declined automatically and providers notified</li>
            </ul>
          </div>
        )}
      </Modal>

      <RecommendationsModal open={showRecs} onClose={() => setShowRecs(false)} requestId={r.id} onInvited={() => { setShowRecs(false); reload(); }} />
    </>
  );
}

function RecommendationsModal({ open, onClose, requestId, onInvited }: { open: boolean; onClose: () => void; requestId: string; onInvited: () => void }) {
  const { data, loading } = useApi<{ results: MatchResult[] }>(open ? `/requests/${requestId}/recommendations` : null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={<span className="flex items-center gap-1.5"><Sparkles className="size-4 text-brand-600" /> Recommended providers</span>}
      footer={
        <Button
          disabled={!selected.length}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await api(`/requests/${requestId}/invite`, { body: { provider_ids: selected } });
            setBusy(false);
            setSelected([]);
            onInvited();
          }}
        >
          Invite {selected.length || ''}
        </Button>
      }
    >
      {loading ? (
        <Spinner />
      ) : data?.results.length ? (
        <div className="grid gap-2 md:grid-cols-2">
          {data.results.map((m) => (
            <ProviderCard key={m.provider.id} p={m.provider} match={m} selected={selected.includes(m.provider.id)} onSelect={() => setSelected((s) => (s.includes(m.provider.id) ? s.filter((x) => x !== m.provider.id) : [...s, m.provider.id]))} />
          ))}
        </div>
      ) : (
        <Empty title="Everyone suitable has been invited" />
      )}
    </Modal>
  );
}

function ProviderView({ data, reload }: { data: Extract<RequestView, { role: 'provider' }>; reload: () => void }) {
  const r = data.request;
  const q = data.myQuote;
  const editable = r.status === 'open' && (!q || q.status === 'submitted' || q.status === 'withdrawn');
  const [form, setForm] = useState({
    amount: q?.amount ? String(q.amount) : '',
    currency: q?.currency ?? 'INR',
    transit_days: q?.transit_days ? String(q.transit_days) : '',
    valid_until: q?.valid_until?.slice(0, 10) ?? '',
    terms: q?.terms ?? '',
  });
  const [items, setItems] = useState<{ description: string; amount: string }[]>(q?.line_items.map((l) => ({ description: l.description, amount: String(l.amount) })) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((x) => ({ ...x, [k]: e.target.value }));
  const itemsTotal = items.reduce((s, i) => s + (Number(i.amount) || 0), 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/requests/${r.id}/quotes`, {
        body: {
          amount: Number(form.amount),
          currency: form.currency,
          transit_days: form.transit_days ? Number(form.transit_days) : null,
          valid_until: form.valid_until ? new Date(form.valid_until + 'T23:59:00').toISOString() : null,
          terms: form.terms || null,
          line_items: items.filter((i) => i.description).map((i) => ({ description: i.description, amount: Number(i.amount) || 0 })),
        },
      });
      reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {data.myInvite && data.myInvite.match_reasons.length > 0 && (
        <Card title={<span className="flex items-center gap-1.5"><Sparkles className="size-4 text-brand-600" /> Why you were matched</span>}>
          <div className="flex items-center gap-3">
            {data.myInvite.match_score !== null && <ScoreRing score={data.myInvite.match_score} />}
            <div className="flex flex-wrap gap-1">{data.myInvite.match_reasons.map((m) => <Badge key={m} tone="brand">{m}</Badge>)}</div>
          </div>
        </Card>
      )}
      {q && q.status !== 'submitted' && (
        <Card>
          <div className="flex items-center gap-3 text-sm">
            <StatusBadge status={q.status} />
            <span>Your quote of <b>{fmtMoney(q.amount, q.currency)}</b> was {q.status}.</span>
            {q.status === 'accepted' && r.shipment && <Link to={`/shipments/${r.shipment.id}`} className="font-medium text-brand-700">Open shipment workspace →</Link>}
          </div>
        </Card>
      )}
      {editable ? (
        <Card title={q?.status === 'submitted' ? 'Revise your quote' : 'Submit your quote'}>
          <form onSubmit={submit} className="space-y-4">
            <ErrorBox error={error} />
            <div className="grid gap-3 sm:grid-cols-4">
              <Field label="Total amount" className="sm:col-span-2"><Input type="number" required min={1} step="0.01" value={form.amount} onChange={set('amount')} /></Field>
              <Field label="Currency"><Input maxLength={3} value={form.currency} onChange={(e) => setForm((x) => ({ ...x, currency: e.target.value.toUpperCase() }))} /></Field>
              <Field label="Transit days"><Input type="number" min={0} value={form.transit_days} onChange={set('transit_days')} /></Field>
              <Field label="Valid until"><Input type="date" value={form.valid_until} onChange={set('valid_until')} /></Field>
            </div>
            <div>
              <div className="label">Line items</div>
              <div className="space-y-2">
                {items.map((it, i) => (
                  <div key={i} className="flex gap-2">
                    <Input placeholder="Description" value={it.description} onChange={(e) => setItems((x) => x.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))} />
                    <Input type="number" placeholder="Amount" className="w-36" value={it.amount} onChange={(e) => setItems((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
                    <Button type="button" variant="ghost" onClick={() => setItems((x) => x.filter((_, j) => j !== i))}><X className="size-4" /></Button>
                  </div>
                ))}
              </div>
              <div className="mt-2 flex items-center gap-3">
                <Button type="button" size="sm" variant="secondary" icon={<Plus className="size-3.5" />} onClick={() => setItems((x) => [...x, { description: '', amount: '' }])}>Add line</Button>
                {items.length > 0 && (
                  <button type="button" className="text-xs text-brand-700" onClick={() => setForm((f) => ({ ...f, amount: String(itemsTotal) }))}>
                    Use line total ({fmtMoney(itemsTotal, form.currency || 'INR')})
                  </button>
                )}
              </div>
            </div>
            <Field label="Terms & conditions"><Textarea value={form.terms} onChange={set('terms')} /></Field>
            <div className="flex justify-between">
              <div className="flex gap-2">
                {data.myInvite && !q && data.myInvite.status !== 'declined' && (
                  <Button type="button" variant="ghost" onClick={async () => { const reason = prompt('Reason for declining (optional)') ?? undefined; await api(`/requests/${r.id}/decline`, { body: { reason } }); reload(); }}>
                    Decline
                  </Button>
                )}
                {q?.status === 'submitted' && (
                  <Button type="button" variant="ghost" onClick={async () => { await api(`/quotes/${q.id}/withdraw`, { method: 'POST' }); reload(); }}>Withdraw quote</Button>
                )}
              </div>
              <Button type="submit" loading={busy}>{q?.status === 'submitted' ? 'Update quote' : 'Submit quote'}</Button>
            </div>
          </form>
        </Card>
      ) : (
        !q && <Card><Empty title="This request is closed" /></Card>
      )}
    </>
  );
}
