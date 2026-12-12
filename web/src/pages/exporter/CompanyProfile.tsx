import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/context/auth';
import { Button, Card, ErrorState, Field, Input, Notice, PageHeader, Spinner, Textarea, useToast } from '@/components/ui';

interface Company {
  name: string;
  contactName: string;
  phone: string | null;
  contactEmail: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  iec: string | null;
  gstin: string | null;
  checks: { ok: boolean; field: string; message: string }[];
  canEdit: boolean;
}

const KEYS = ['name', 'contactName', 'phone', 'contactEmail', 'address', 'city', 'state', 'iec', 'gstin'] as const;

export function CompanyProfile() {
  const { me, reload } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['company'], queryFn: () => api<Company>('/cr/company') });
  const [f, setF] = useState<Record<string, string>>({});
  useEffect(() => {
    if (q.data) setF(Object.fromEntries(KEYS.map((k) => [k, q.data[k] ?? ''])));
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api('/cr/company', { method: 'PATCH', body: f }),
    onSuccess: () => {
      toast.success('Company profile saved');
      void qc.invalidateQueries({ queryKey: ['company'] });
      void reload();
    },
  });
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const c = q.data!;
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const ro = !c.canEdit;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Company profile" subtitle="Shown to the Customs Broker you invite, so they know who they are working for." />
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {ro && <Notice tone="info">Only the account owner can change company details.</Notice>}
        {save.isError && <Notice tone="danger">{errorMessage(save.error)}</Notice>}
        <Card title="Business">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Business / legal name" required className="sm:col-span-2">{(id) => <Input id={id} value={f.name ?? ''} onChange={set('name')} disabled={ro} required minLength={2} />}</Field>
            <Field label="Business address" className="sm:col-span-2">{(id) => <Textarea id={id} value={f.address ?? ''} onChange={set('address')} disabled={ro} maxLength={500} rows={2} />}</Field>
            <Field label="City">{(id) => <Input id={id} value={f.city ?? ''} onChange={set('city')} disabled={ro} />}</Field>
            <Field label="State">{(id) => <Input id={id} value={f.state ?? ''} onChange={set('state')} disabled={ro} />}</Field>
          </div>
        </Card>
        <Card title="Contact">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Contact person" required>{(id) => <Input id={id} value={f.contactName ?? ''} onChange={set('contactName')} disabled={ro} required minLength={2} />}</Field>
            <Field label="Business phone">{(id) => <Input id={id} type="tel" value={f.phone ?? ''} onChange={set('phone')} disabled={ro} />}</Field>
            <Field label="Business email" hint={`Your sign-in email is ${me?.email}.`}>{(id) => <Input id={id} type="email" value={f.contactEmail ?? ''} onChange={set('contactEmail')} disabled={ro} />}</Field>
          </div>
        </Card>
        <Card title="Trade identifiers">
          <p className="mb-3 text-xs text-slate-500">We only check the format of these numbers. They are not verified with DGFT or the GST network. GSTIN is entered where applicable to your business.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="IEC (Importer-Exporter Code)" hint="10 characters.">{(id) => <Input id={id} value={f.iec ?? ''} onChange={set('iec')} disabled={ro} maxLength={10} className="uppercase" />}</Field>
            <Field label="GSTIN" hint="15 characters, where applicable.">{(id) => <Input id={id} value={f.gstin ?? ''} onChange={set('gstin')} disabled={ro} maxLength={15} className="uppercase" />}</Field>
          </div>
          {c.checks.length > 0 && (
            <ul className="mt-3 space-y-1">
              {c.checks.map((ch, i) => (
                <li key={i} className={ch.ok ? 'text-xs text-slate-600' : 'text-xs text-amber-800'}>
                  {ch.field === 'gstin' ? 'GSTIN' : 'IEC'}: {ch.message} (format check only)
                </li>
              ))}
            </ul>
          )}
        </Card>
        {!ro && (
          <Button type="submit" loading={save.isPending}>
            Save company profile
          </Button>
        )}
      </form>
    </div>
  );
}
