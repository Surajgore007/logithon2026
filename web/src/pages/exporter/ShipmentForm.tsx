import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CR_CURRENCIES, CR_FIELD_GROUPS, CR_INCOTERMS, CR_MODES, CR_PACKAGE_TYPES } from '@softlink/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { currencyDigits, todayIso } from '@/lib/format';
import type { Shipment, ShipmentDetail } from '@/lib/types';
import { Badge, Button, Card, cx, ErrorState, Field, Input, Notice, PageHeader, Select, Spinner, Textarea, useToast } from '@/components/ui';

type FormState = Record<string, string | boolean>;

const TEXT_FIELDS = ['poRef', 'mode', 'originCountry', 'destCountry', 'dispatchPlace', 'loadingPort', 'destPort', 'cargoReadyDate', 'targetShipDate', 'goodsDescription', 'hsCode', 'quantityUnit', 'packageType', 'dimensions', 'currency', 'invoiceNo', 'invoiceDate', 'goodsOriginCountry', 'incoterm', 'incotermPlace', 'otherTerms'] as const;
const NUM_FIELDS = ['quantity', 'grossWeightKg', 'netWeightKg', 'volumeCbm'] as const;

function fromShipment(s?: Shipment): FormState {
  const f: FormState = { originCountry: 'India', hsNeedsConfirmation: false };
  if (!s) return f;
  for (const k of TEXT_FIELDS) f[k] = (s[k] as string | null) ?? '';
  for (const k of NUM_FIELDS) f[k] = s[k] === null || s[k] === undefined ? '' : String(s[k]);
  f.packages = s.packages === null ? '' : String(s.packages);
  f.hsNeedsConfirmation = !!s.hsNeedsConfirmation;
  f.value = s.valueMinor === null || s.valueMinor === undefined || !s.currency ? '' : String(Number(s.valueMinor) / 10 ** currencyDigits(s.currency));
  return f;
}

function toPayload(f: FormState) {
  const out: Record<string, unknown> = {};
  for (const k of TEXT_FIELDS) {
    const v = String(f[k] ?? '').trim();
    out[k] = v === '' ? null : v;
  }
  for (const k of NUM_FIELDS) {
    const v = String(f[k] ?? '').trim();
    if (v !== '' && Number.isNaN(Number(v))) throw new Error(`Enter a number for ${k}`);
    out[k] = v === '' ? null : Number(v);
  }
  const pk = String(f.packages ?? '').trim();
  if (pk !== '' && !/^\d+$/.test(pk)) throw new Error('Number of packages must be a whole number');
  out.packages = pk === '' ? null : Number(pk);
  out.hsNeedsConfirmation = !!f.hsNeedsConfirmation;
  if (out.hsNeedsConfirmation && out.hsCode) out.hsNeedsConfirmation = false;
  const val = String(f.value ?? '').trim().replace(/,/g, '');
  if (val !== '') {
    if (!out.currency) throw new Error('Choose the currency of the commercial value');
    if (!/^\d+(\.\d+)?$/.test(val)) throw new Error('Enter the commercial value as a number, e.g. 12500.50');
    out.valueMinor = Math.round(Number(val) * 10 ** currencyDigits(String(out.currency)));
  } else out.valueMinor = null;
  return out;
}

const groupOf = (k: string) =>
  (CR_FIELD_GROUPS.requiredToCreate as readonly string[]).includes(k)
    ? 'required'
    : (CR_FIELD_GROUPS.beforeFiling as readonly string[]).includes(k)
      ? 'filing'
      : (CR_FIELD_GROUPS.conditional as readonly string[]).includes(k)
        ? 'conditional'
        : 'optional';

function Tag({ k }: { k: string }) {
  const g = groupOf(k);
  if (g === 'required') return <Badge tone="danger">Required to create</Badge>;
  if (g === 'filing') return <Badge tone="warning">Needed before customs filing</Badge>;
  if (g === 'conditional') return <Badge tone="info">If applicable</Badge>;
  return <Badge>Optional</Badge>;
}

function Section({ letter, title, children, note }: { letter: string; title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <Card title={`${letter}. ${title}`}>
      {note && <p className="mb-4 text-xs text-slate-500">{note}</p>}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>
    </Card>
  );
}

export function ShipmentForm() {
  const { id } = useParams();
  const editing = !!id;
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['shipment', id], queryFn: () => api<ShipmentDetail>(`/cr/shipments/${id}`), enabled: editing });
  const [f, setF] = useState<FormState>(() => fromShipment());
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const STEPS = ['Basics & Route', 'Cargo', 'Trade Terms', 'Documents & Save'] as const;
  useEffect(() => {
    if (q.data && loadedVersion === null) {
      setF(fromShipment(q.data.shipment));
      setLoadedVersion(q.data.shipment.version);
    }
  }, [q.data, loadedVersion]);

  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const txt = (k: string, label: string, props: Record<string, unknown> = {}, hint?: ReactNode) => (
    <Field label={label} hint={hint} required={groupOf(k) === 'required'}>
      {(fid) => (
        <div className="space-y-1">
          <Input id={fid} value={String(f[k] ?? '')} onChange={set(k)} {...props} />
          <Tag k={k} />
        </div>
      )}
    </Field>
  );
  const sel = (k: string, label: string, options: readonly (string | { id: string; label: string })[], hint?: ReactNode) => (
    <Field label={label} hint={hint} required={groupOf(k) === 'required'}>
      {(fid) => (
        <div className="space-y-1">
          <Select id={fid} value={String(f[k] ?? '')} onChange={set(k)}>
            <option value="">Not specified</option>
            {options.map((o) => (typeof o === 'string' ? <option key={o}>{o}</option> : <option key={o.id} value={o.id}>{o.label}</option>))}
          </Select>
          <Tag k={k} />
        </div>
      )}
    </Field>
  );

  const save = useMutation({
    mutationFn: async (activate: boolean) => {
      const body = toPayload(f);
      let s: Shipment;
      if (editing) s = await api<Shipment>(`/cr/shipments/${id}`, { method: 'PATCH', body: { ...body, version: loadedVersion ?? q.data!.shipment.version } });
      else s = await api<Shipment>('/cr/shipments', { body });
      if (activate) s = await api<Shipment>(`/cr/shipments/${s.id}/activate`, { method: 'POST' });
      return { s, activate };
    },
    onSuccess: ({ s, activate }) => {
      void qc.invalidateQueries({ queryKey: ['shipment', s.id] });
      void qc.invalidateQueries({ queryKey: ['shipments'] });
      void qc.invalidateQueries({ queryKey: ['overview'] });
      toast.success(activate ? `Shipment ${s.ref} created` : editing ? 'Changes saved' : `Draft ${s.ref} saved`);
      nav(`/shipments/${s.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && e.code === 'stale_version') setErr('Someone else changed this shipment while you were editing. Reload the page to see their changes, then make yours again.');
      else setErr(errorMessage(e));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
  });

  if (editing && q.isLoading) return <Spinner />;
  if (editing && q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const s = q.data?.shipment;
  const isDraft = !editing || s?.status === 'draft';
  const sbFiled = q.data?.milestones.find((m) => m.type === 'sb_filing')?.status === 'filed';
  const brokerOnBoard = q.data?.broker?.invitation?.firstAcceptedAt;
  const missingRequired = CR_FIELD_GROUPS.requiredToCreate.filter((k) => !String(f[k] ?? '').trim());

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={editing ? `Edit ${s?.ref}` : 'New shipment'}
        subtitle={
          isDraft
            ? 'Enter what you know now. You can save a draft and complete it later. Only three fields are needed to create the shipment.'
            : 'Changes are saved as a new version. The original values stay in the history.'
        }
      />
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          setErr(null);
          save.mutate(false);
        }}
      >
        {err && <Notice tone="danger">{err}</Notice>}
        {!isDraft && brokerOnBoard && <Notice tone="warning" title="Your Customs Broker will be notified">Changes made after the broker started work are flagged for their review.</Notice>}
        {sbFiled && (
          <Notice tone="warning" title="The Shipping Bill has already been filed">
            Changing these details here does not amend the Shipping Bill. If the filed information must change, ask your Customs Broker to handle the amendment through the authorised customs process.
          </Notice>
        )}

        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Shipment sections">
          {STEPS.map((label, idx) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={step === idx}
              onClick={() => setStep(idx)}
              className={cx(
                'rounded-full border px-3 py-1 text-xs font-medium',
                step === idx ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
              )}
            >
              {idx + 1}. {label}
            </button>
          ))}
        </div>

        {step === 0 && (
          <>
            <Section letter="A" title="Shipment identity" note="A unique shipment reference is generated automatically.">
          {editing && (
            <Field label="Shipment reference">{(fid) => <Input id={fid} value={s?.ref ?? ''} disabled />}</Field>
          )}
          {txt('poRef', 'Buyer purchase order reference', { maxLength: 80 })}
          {sel('mode', 'Transport mode', CR_MODES)}
          <Field label="Shipment type">{(fid) => <Input id={fid} value="Export" disabled />}</Field>
        </Section>

        <Section letter="B" title="Route" note="Enter only actual information. Leave anything you do not know yet empty.">
          {txt('originCountry', 'Country of origin', { maxLength: 80 })}
          {txt('destCountry', 'Destination country', { maxLength: 80, placeholder: 'e.g. United Arab Emirates' })}
          {txt('dispatchPlace', 'Place of dispatch (factory / warehouse)', { maxLength: 200 })}
          {txt('loadingPort', 'Port / airport of loading', { maxLength: 120, placeholder: 'e.g. Nhava Sheva (INNSA1)' })}
          {txt('destPort', 'Destination port / airport', { maxLength: 120 })}
          <div />
          {txt('cargoReadyDate', 'Expected cargo-ready date', { type: 'date' })}
          {txt('targetShipDate', 'Target shipment date', { type: 'date' })}
        </Section>
          </>
        )}

        {step === 1 && (
          <Section letter="C" title="Cargo information">
          <Field label="Goods description" required className="sm:col-span-2">
            {(fid) => (
              <div className="space-y-1">
                <Textarea id={fid} value={String(f.goodsDescription ?? '')} onChange={set('goodsDescription')} maxLength={1000} placeholder="Describe the goods as they appear on your invoice, e.g. “Wooden dining chairs, sheesham wood, assembled”." />
                <Tag k="goodsDescription" />
              </div>
            )}
          </Field>
          <Field label="HS code" hint="Enter it only if you know it. The platform does not suggest or certify HS codes.">
            {(fid) => (
              <div className="space-y-1">
                <Input id={fid} value={String(f.hsCode ?? '')} onChange={set('hsCode')} inputMode="numeric" maxLength={8} placeholder="4 to 8 digits" />
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={!!f.hsNeedsConfirmation} onChange={(e) => setF((x) => ({ ...x, hsNeedsConfirmation: e.target.checked }))} />
                  I don&apos;t know it – ask the broker to confirm
                </label>
                <Tag k="hsCode" />
              </div>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-2">
            {txt('quantity', 'Quantity', { type: 'number', min: 0, step: 'any' })}
            {txt('quantityUnit', 'Unit', { maxLength: 30, placeholder: 'pcs, kg, sets' })}
          </div>
          {txt('packages', 'Number of packages', { type: 'number', min: 0, step: 1 })}
          {sel('packageType', 'Package type', CR_PACKAGE_TYPES)}
          {txt('grossWeightKg', 'Gross weight (kg)', { type: 'number', min: 0, step: 'any' })}
          {txt('netWeightKg', 'Net weight (kg)', { type: 'number', min: 0, step: 'any' })}
          {txt('dimensions', 'Dimensions', { maxLength: 300, placeholder: 'e.g. 120 × 80 × 100 cm per pallet' })}
          {txt('volumeCbm', 'Volume (CBM)', { type: 'number', min: 0, step: 'any' })}
          {sel('currency', 'Currency', CR_CURRENCIES)}
          <Field label="Commercial value (invoice total)">
            {(fid) => (
              <div className="space-y-1">
                <Input id={fid} value={String(f.value ?? '')} onChange={set('value')} inputMode="decimal" placeholder="e.g. 12500.00" />
                <Tag k="valueMinor" />
              </div>
            )}
          </Field>
          {txt('invoiceNo', 'Invoice number', { maxLength: 60 })}
          {txt('invoiceDate', 'Invoice date', { type: 'date', max: todayIso() })}
          {txt('goodsOriginCountry', 'Country of origin of goods', { maxLength: 80 }, 'If different from the country of dispatch.')}
        </Section>
        )}

        {step === 2 && (
          <Section letter="D" title="Trade terms" note="Who pays for what depends on your contract with the buyer and the agreed Incoterms rule.">
          {sel('incoterm', 'Incoterms rule', CR_INCOTERMS)}
          {txt('incotermPlace', 'Named place / port for the Incoterm', { maxLength: 120, placeholder: 'e.g. FOB Nhava Sheva' })}
          <Field label="Other relevant trade terms" className="sm:col-span-2">
            {(fid) => <Textarea id={fid} value={String(f.otherTerms ?? '')} onChange={set('otherTerms')} maxLength={1000} placeholder="Payment terms or other details your broker should know (optional)." />}
          </Field>
        </Section>
        )}

        {step === 3 && (
          <>
            <Card title="E. Shipment documents">
          <p className="text-sm text-slate-600">
            {editing ? (
              <>Upload and manage documents on the <Link className="underline" to={`/shipments/${id}#documents`}>shipment page</Link>.</>
            ) : (
              'After you save, you can upload the commercial invoice, packing list and any other documents on the shipment page. Documents stay private until you share them with your broker.'
            )}
          </p>
        </Card>

        <Card title={isDraft ? 'F. Save shipment' : 'Save changes'}>
          {isDraft && (
            <div className="mb-4 space-y-2 text-sm text-slate-600">
              {missingRequired.length > 0 ? (
                <Notice tone="info">To create the shipment, fill in: {missingRequired.map((k) => ({ goodsDescription: 'goods description', destCountry: 'destination country', mode: 'transport mode' })[k]).join(', ')}. You can save a draft without them.</Notice>
              ) : (
                <p>Creating the shipment makes it active so you can invite your Customs Broker. It does not mean the shipment is ready for export; the broker will tell you what else is needed.</p>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {isDraft ? (
              <>
                <Button type="submit" variant="secondary" loading={save.isPending && save.variables === false}>
                  Save as draft
                </Button>
                <Button onClick={() => { setErr(null); save.mutate(true); }} loading={save.isPending && save.variables === true} disabled={missingRequired.length > 0}>
                  Save and create shipment
                </Button>
              </>
            ) : (
              <Button type="submit" loading={save.isPending}>
                Save changes
              </Button>
            )}
            <Button variant="ghost" onClick={() => nav(editing ? `/shipments/${id}` : '/shipments')}>
              Cancel
            </Button>
          </div>
        </Card>
          </>
        )}

        {step < 3 && (
          <div className="flex items-center justify-between border-t border-slate-200 pt-4">
            <div className="flex gap-2">
              {step > 0 && (
                <Button variant="secondary" onClick={() => setStep((s) => s - 1)}>
                  Back
                </Button>
              )}
              {isDraft && (
                <Button type="submit" variant="ghost" loading={save.isPending && save.variables === false}>
                  Save draft
                </Button>
              )}
            </div>
            <Button onClick={() => setStep((s) => s + 1)}>
              Next: {STEPS[step + 1]}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
