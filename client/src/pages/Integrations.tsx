import { useState } from 'react';
import { BookOpen, Download, FileUp, KeyRound, Plus, Send, Trash2, Webhook } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { api, download, errorMessage } from '@/lib/api';
import { API_SCOPES, WEBHOOK_EVENTS } from '@/lib/meta';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, StatusBadge, Tabs, cx } from '@/components/ui';

type Tab = 'imports' | 'keys' | 'webhooks' | 'docs';

export function IntegrationsPage() {
  const [tab, setTab] = useState<Tab>('imports');
  return (
    <>
      <PageHeader title="Integrations" subtitle="Connect ERP, TMS and CHA software. Use file imports and secure links where no API is available." />
      <Tabs<Tab>
        tabs={[
          { id: 'imports', label: <span className="flex items-center gap-1.5"><FileUp className="size-4" /> File imports</span> },
          { id: 'keys', label: <span className="flex items-center gap-1.5"><KeyRound className="size-4" /> API keys</span> },
          { id: 'webhooks', label: <span className="flex items-center gap-1.5"><Webhook className="size-4" /> Webhooks</span> },
          { id: 'docs', label: <span className="flex items-center gap-1.5"><BookOpen className="size-4" /> API reference</span> },
        ]}
        value={tab}
        onChange={setTab}
      />
      <div className="mt-5">
        {tab === 'imports' && <Imports />}
        {tab === 'keys' && <ApiKeys />}
        {tab === 'webhooks' && <Webhooks />}
        {tab === 'docs' && <ApiDocs />}
      </div>
    </>
  );
}

interface ImportKind {
  kind: string;
  description: string;
  required: string[];
  columns: { name: string; aliases: string[] }[];
}
interface ImportResult {
  total_rows: number;
  ok_rows: number;
  error_rows: number;
  dry_run: boolean;
  unmapped_columns: string[];
  results: { row: number; ok: boolean; message: string }[];
}

function Imports() {
  const { data, loading, reload } = useApi<{ kinds: ImportKind[]; history: { id: string; kind: string; file_name: string; total_rows: number; ok_rows: number; error_rows: number; user_label: string; created_at: string }[] }>('/integrations/imports');
  const [kind, setKind] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (loading || !data) return <Spinner />;
  const k = data.kinds.find((x) => x.kind === (kind || data.kinds[0]?.kind));

  const run = async (dryRun: boolean) => {
    if (!file || !k) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('file', file);
    try {
      setResult(await api<ImportResult>(`/integrations/imports/${k.kind}${dryRun ? '?dry_run=true' : ''}`, { form }));
      if (!dryRun) reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Import a CSV">
        <div className="space-y-3">
          <Field label="What are you importing?">
            <Select options={data.kinds.map((x) => ({ value: x.kind, label: x.kind[0].toUpperCase() + x.kind.slice(1) }))} value={k?.kind ?? ''} onChange={(e) => { setKind(e.target.value); setResult(null); }} />
          </Field>
          {k && (
            <>
              <p className="text-sm text-slate-600">{k.description}</p>
              <details className="rounded-lg bg-slate-50 p-3 text-xs">
                <summary className="cursor-pointer font-medium text-slate-700">Columns & recognised header names</summary>
                <ul className="mt-2 space-y-1">
                  {k.columns.map((c) => (
                    <li key={c.name}>
                      <code className={cx('font-semibold', k.required.includes(c.name) && 'text-brand-700')}>{c.name}</code>
                      {k.required.includes(c.name) && ' *'}
                      {c.aliases.length > 0 && <span className="text-slate-400"> - also: {c.aliases.join(', ')}</span>}
                    </li>
                  ))}
                </ul>
              </details>
              <Button size="sm" variant="secondary" icon={<Download className="size-3.5" />} onClick={() => download(`/integrations/imports/${k.kind}/template`, `logiconnect-${k.kind}-template.csv`)}>
                Download template
              </Button>
              <input type="file" accept=".csv,text/csv" className="block w-full text-sm" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); }} />
              <ErrorBox error={error} />
              <div className="flex gap-2">
                <Button variant="secondary" disabled={!file} loading={busy} onClick={() => run(true)}>Validate (dry run)</Button>
                <Button disabled={!file} loading={busy} onClick={() => run(false)}>Import</Button>
              </div>
            </>
          )}
        </div>
      </Card>
      <div className="space-y-5">
        {result && (
          <Card title={result.dry_run ? 'Validation result' : 'Import result'}>
            <div className="mb-3 flex gap-2 text-sm">
              <Badge tone="emerald">{result.ok_rows} ok</Badge>
              <Badge tone={result.error_rows ? 'rose' : 'slate'}>{result.error_rows} errors</Badge>
              <Badge>{result.total_rows} rows</Badge>
            </div>
            {result.unmapped_columns.length > 0 && <p className="mb-2 text-xs text-amber-700">Ignored columns: {result.unmapped_columns.join(', ')}</p>}
            <ul className="scrollbar-thin max-h-64 space-y-1 overflow-y-auto text-xs">
              {result.results.map((r) => (
                <li key={r.row} className={r.ok ? 'text-slate-600' : 'text-rose-700'}>Row {r.row}: {r.message}</li>
              ))}
            </ul>
          </Card>
        )}
        <Card title="Import history" bodyClass="p-0">
          {data.history.length ? (
            <table className="table-base">
              <thead><tr><th>File</th><th>Type</th><th>Result</th><th>When</th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td className="text-xs">{h.file_name}<div className="text-slate-400">{h.user_label}</div></td>
                    <td className="text-xs">{h.kind}</td>
                    <td className="text-xs">{h.ok_rows}/{h.total_rows} {h.error_rows > 0 && <span className="text-rose-600">({h.error_rows} errors)</span>}</td>
                    <td className="text-xs text-slate-500">{timeAgo(h.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty title="No imports yet" />
          )}
        </Card>
      </div>
    </div>
  );
}

function ApiKeys() {
  const { data, loading, reload } = useApi<{ id: string; name: string; prefix: string; scopes: string[]; created_at: string; last_used_at: string | null; revoked_at: string | null }[]>('/integrations/api-keys');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([...API_SCOPES]);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title="API keys" action={<Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => { setCreating(true); setNewKey(null); setName(''); }}>New key</Button>} bodyClass="p-0">
      {loading && !data ? (
        <Spinner />
      ) : data?.length ? (
        <table className="table-base">
          <thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Last used</th><th></th></tr></thead>
          <tbody>
            {data.map((k) => (
              <tr key={k.id} className={cx(k.revoked_at && 'opacity-50')}>
                <td className="font-medium">{k.name}</td>
                <td><code className="text-xs">{k.prefix}…</code></td>
                <td><div className="flex flex-wrap gap-1">{k.scopes.map((s) => <Badge key={s}>{s}</Badge>)}</div></td>
                <td className="text-xs text-slate-500">{k.last_used_at ? timeAgo(k.last_used_at) : 'Never'}</td>
                <td className="text-right">
                  {k.revoked_at ? <StatusBadge status="cancelled" label="Revoked" /> : (
                    <Button size="sm" variant="ghost" onClick={async () => { if (confirm('Revoke this key? Systems using it will stop working.')) { await api(`/integrations/api-keys/${k.id}`, { method: 'DELETE' }); reload(); } }}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty title="No API keys" body="Create a key for your ERP, TMS or CHA software to read shipments and push milestones and documents." />
      )}
      <Modal
        open={creating}
        onClose={() => { setCreating(false); reload(); }}
        title="Create API key"
        footer={!newKey && <Button disabled={name.length < 2} onClick={async () => { try { const r = await api<{ key: string }>('/integrations/api-keys', { body: { name, scopes } }); setNewKey(r.key); } catch (e) { setError(errorMessage(e)); } }}>Create</Button>}
      >
        {newKey ? (
          <div className="space-y-2">
            <p className="text-sm text-amber-700">Copy this key now - it will not be shown again.</p>
            <Input readOnly value={newKey} onFocus={(e) => e.target.select()} />
            <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(newKey)}>Copy</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <ErrorBox error={error} />
            <Field label="Name"><Input placeholder="e.g. Tally ERP sync" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Scopes">
              <div className="grid grid-cols-2 gap-1">
                {API_SCOPES.map((s) => (
                  <label key={s} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes((x) => (e.target.checked ? [...x, s] : x.filter((y) => y !== s)))} />
                    <code className="text-xs">{s}</code>
                  </label>
                ))}
              </div>
            </Field>
          </div>
        )}
      </Modal>
    </Card>
  );
}

interface Hook {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  last_status: number | null;
  last_delivery_at: string | null;
  failure_count: number;
  secret: string;
}

function Webhooks() {
  const { data, loading, reload } = useApi<Hook[]>('/integrations/webhooks');
  const [creating, setCreating] = useState(false);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['*']);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Hook | null>(null);
  return (
    <>
      <Card title="Webhooks" action={<Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => { setCreating(true); setSecret(null); }}>Add endpoint</Button>} bodyClass="p-0">
        {loading && !data ? (
          <Spinner />
        ) : data?.length ? (
          <table className="table-base">
            <thead><tr><th>Endpoint</th><th>Events</th><th>Last delivery</th><th></th></tr></thead>
            <tbody>
              {data.map((h) => (
                <tr key={h.id}>
                  <td className="max-w-xs">
                    <code className="block truncate text-xs">{h.url}</code>
                    {!h.active && <Badge tone="slate">paused</Badge>}
                  </td>
                  <td><div className="flex flex-wrap gap-1">{h.events.map((e) => <Badge key={e}>{e === '*' ? 'all events' : e}</Badge>)}</div></td>
                  <td className="text-xs">
                    {h.last_delivery_at ? (
                      <span className={h.last_status && h.last_status < 300 ? 'text-emerald-700' : 'text-rose-600'}>{h.last_status ?? 'error'} · {timeAgo(h.last_delivery_at)}</span>
                    ) : 'Never'}
                    {h.failure_count > 0 && <div className="text-rose-600">{h.failure_count} consecutive failures</div>}
                  </td>
                  <td>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" title="Send test" onClick={async () => { await api(`/integrations/webhooks/${h.id}/test`, { method: 'POST' }); reload(); }}><Send className="size-3.5" /></Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeliveries(h)}>Log</Button>
                      <Button size="sm" variant="ghost" onClick={async () => { await api(`/integrations/webhooks/${h.id}`, { method: 'PATCH', body: { active: !h.active } }); reload(); }}>{h.active ? 'Pause' : 'Resume'}</Button>
                      <Button size="sm" variant="ghost" onClick={async () => { if (confirm('Delete this webhook?')) { await api(`/integrations/webhooks/${h.id}`, { method: 'DELETE' }); reload(); } }}><Trash2 className="size-3.5" /></Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="No webhooks" body="Receive signed HTTP callbacks when milestones, tasks, documents or quotes change, to keep your own systems in sync." />
        )}
      </Card>
      <Modal
        open={creating}
        onClose={() => { setCreating(false); reload(); }}
        title="Add webhook endpoint"
        footer={!secret && <Button disabled={!url} onClick={async () => { try { const r = await api<{ secret: string }>('/integrations/webhooks', { body: { url, events } }); setSecret(r.secret); } catch (e) { setError(errorMessage(e)); } }}>Create</Button>}
      >
        {secret ? (
          <div className="space-y-2">
            <p className="text-sm text-amber-700">Signing secret (shown once). Verify the <code>X-LogiConnect-Signature</code> header: <code>sha256=HMAC_SHA256(secret, rawBody)</code>.</p>
            <Input readOnly value={secret} onFocus={(e) => e.target.select()} />
          </div>
        ) : (
          <div className="space-y-3">
            <ErrorBox error={error} />
            <Field label="Endpoint URL"><Input placeholder="https://erp.example.com/hooks/logiconnect" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
            <Field label="Events">
              <label className="mb-1 flex items-center gap-1.5 text-sm"><input type="checkbox" checked={events.includes('*')} onChange={(e) => setEvents(e.target.checked ? ['*'] : [])} /> All events</label>
              {!events.includes('*') && (
                <div className="grid grid-cols-2 gap-1">
                  {WEBHOOK_EVENTS.map((ev) => (
                    <label key={ev} className="flex items-center gap-1.5 text-xs">
                      <input type="checkbox" checked={events.includes(ev)} onChange={(e) => setEvents((x) => (e.target.checked ? [...x, ev] : x.filter((y) => y !== ev)))} />
                      <code>{ev}</code>
                    </label>
                  ))}
                </div>
              )}
            </Field>
          </div>
        )}
      </Modal>
      {deliveries && <DeliveriesModal hook={deliveries} onClose={() => setDeliveries(null)} />}
    </>
  );
}

function DeliveriesModal({ hook, onClose }: { hook: Hook; onClose: () => void }) {
  const { data } = useApi<{ id: string; event: string; status_code: number | null; success: number; attempt: number; error: string | null; duration_ms: number; created_at: string; payload: string }[]>(`/integrations/webhooks/${hook.id}/deliveries`);
  return (
    <Modal open onClose={onClose} wide title="Delivery log">
      {!data ? <Spinner /> : data.length ? (
        <ul className="divide-y divide-slate-100 text-xs">
          {data.map((d) => (
            <li key={d.id} className="py-2">
              <div className="flex justify-between">
                <span><code className="font-semibold">{d.event}</code> · attempt {d.attempt} · {d.duration_ms} ms</span>
                <span className={d.success ? 'text-emerald-700' : 'text-rose-600'}>{d.status_code ?? d.error} · {timeAgo(d.created_at)}</span>
              </div>
              <details><summary className="cursor-pointer text-slate-400">payload</summary><pre className="mt-1 overflow-x-auto rounded bg-slate-900 p-2 text-[11px] text-slate-100">{JSON.stringify(JSON.parse(d.payload), null, 2)}</pre></details>
            </li>
          ))}
        </ul>
      ) : <Empty title="No deliveries yet" />}
    </Modal>
  );
}

const ENDPOINTS: [string, string, string, string][] = [
  ['GET', '/api/v1/me', 'shipments:read', 'Organisation and scopes of the key'],
  ['GET', '/api/v1/shipments?status=active', 'shipments:read', 'Shipments you own or are a party to'],
  ['POST', '/api/v1/shipments', 'shipments:write', 'Create a shipment from your ERP (exporters)'],
  ['GET', '/api/v1/shipments/{id|ref}', 'shipments:read', 'Shipment with parties, milestones, tasks, checklist'],
  ['POST', '/api/v1/shipments/{id|ref}/milestones/{code}', 'shipments:write', 'Update one milestone {status, actual_at, location, note}'],
  ['POST', '/api/v1/shipments/{id|ref}/events', 'shipments:write', 'Batch milestone events [{code, status, ...}]'],
  ['GET', '/api/v1/shipments/{id|ref}/documents', 'documents:read', 'Documents visible to you'],
  ['POST', '/api/v1/shipments/{id|ref}/documents', 'documents:write', 'multipart: file, doc_type, visibility, share_with'],
  ['GET', '/api/v1/documents/{id}/download', 'documents:read', 'Download a document'],
  ['GET', '/api/v1/tasks?status=open', 'shipments:read', 'Tasks assigned to your organisation'],
  ['PATCH', '/api/v1/tasks/{id}', 'tasks:write', 'Acknowledge / progress / complete / block a task'],
  ['GET', '/api/v1/requests?status=open', 'requests:read', 'Service requests you can quote on'],
  ['POST', '/api/v1/requests/{id}/quotes', 'quotes:write', 'Submit or revise a quote'],
];

function ApiDocs() {
  const origin = window.location.origin;
  return (
    <div className="space-y-5">
      <Card title="Partner REST API v1">
        <p className="text-sm text-slate-600">
          Authenticate with the header <code className="rounded bg-slate-100 px-1">X-API-Key: lck_…</code>. Every call goes through the same permission checks, audit trail, notifications and webhooks as the web app. Shipments can be addressed by id, platform reference (<code>SHP-2026-0001</code>) or your own reference.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{`curl -X POST ${origin}/api/v1/shipments/SHP-2026-0001/events \\
  -H "X-API-Key: lck_your_key" -H "Content-Type: application/json" \\
  -d '[{"code":"GATE_IN","status":"done","location":"JNPT CFS","actual_at":"2026-12-12T09:30:00Z"}]'`}</pre>
      </Card>
      <Card title="Endpoints" bodyClass="p-0 overflow-x-auto">
        <table className="table-base">
          <thead><tr><th>Method</th><th>Path</th><th>Scope</th><th>Description</th></tr></thead>
          <tbody>
            {ENDPOINTS.map(([m, p, s, d]) => (
              <tr key={m + p}>
                <td><Badge tone={m === 'GET' ? 'sky' : m === 'POST' ? 'emerald' : 'amber'}>{m}</Badge></td>
                <td><code className="text-xs">{p}</code></td>
                <td><code className="text-xs text-slate-500">{s}</code></td>
                <td className="text-xs text-slate-600">{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="Webhook payload">
        <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{`POST https://your-endpoint
X-LogiConnect-Event: milestone.updated
X-LogiConnect-Signature: sha256=<hex HMAC of raw body with your whsec_ secret>

{ "id": "evt_…", "event": "milestone.updated", "created_at": "…", "org_id": "org_…",
  "data": { "summary": "Gate-in at port / CFS → done", "shipment_id": "shp_…", "ref": "SHP-2026-0001",
            "milestone": "GATE_IN", "status": "done", "actor": "…", "source": "api" } }`}</pre>
        <p className="mt-2 text-xs text-slate-500">Failed deliveries are retried twice with backoff (5 s, 25 s). Events: {WEBHOOK_EVENTS.join(', ')}.</p>
      </Card>
    </div>
  );
}
