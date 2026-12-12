import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Boxes, Building2, Truck } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { errorMessage } from '@/lib/api';
import { SERVICE_CATEGORIES, opt } from '@/lib/meta';
import { Button, ChipSelect, ErrorBox, Field, Input, Select, cx } from '@/components/ui';

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full">
      <div className="hidden w-[44%] flex-col justify-between bg-brand-800 p-10 text-white lg:flex">
        <div className="flex items-center gap-2 text-lg font-bold">
          <Boxes className="size-6" /> LogiConnect
        </div>
        <div>
          <h2 className="text-3xl leading-tight font-semibold">One shared workspace for every export shipment.</h2>
          <p className="mt-4 max-w-md text-brand-100">
            Find verified forwarders, customs brokers, transporters and carriers. Request quotes, assign work, share documents and
            track every milestone together, without the email, phone and WhatsApp chaos.
          </p>
          <ul className="mt-8 space-y-2 text-sm text-brand-100">
            <li>✓ Smart partner matching by lane, location and cargo</li>
            <li>✓ Shared milestones, tasks and document checklists</li>
            <li>✓ Realtime alerts for delays and missing documents</li>
            <li>✓ API, webhooks, CSV imports and secure links for partners</li>
          </ul>
        </div>
        <div className="text-xs text-brand-200">Built for Indian MSME exporters and their logistics partners</div>
      </div>
      <div className="flex flex-1 items-center justify-center p-6">{children}</div>
    </div>
  );
}

const DEMO = [
  { label: 'Exporter · Shree Textiles', email: 'priya@shreetextiles.in' },
  { label: 'Exporter · Moradabad Brass', email: 'arjun@moradabadbrass.in' },
  { label: 'Forwarder · Coromandel', email: 'ops@coromandel.example.in' },
  { label: 'Customs broker · Chennai CHA', email: 'ops@chennaicha.example.in' },
  { label: 'Transporter · Kaveri', email: 'ops@kaveri.example.in' },
  { label: 'Platform admin', email: 'admin@logiconnect.in' },
];

export function LoginPage() {
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const from = (location.state as { from?: string } | null)?.from ?? '/';
  if (user) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent, creds?: { email: string; password: string }) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(creds?.email ?? email, creds?.password ?? password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold text-slate-900">Sign in</h1>
        <p className="mt-1 text-sm text-slate-500">
          New here?{' '}
          <Link to="/register" className="font-medium text-brand-700 hover:underline">
            Create an account
          </Link>
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <ErrorBox error={error} />
          <Field label="Email">
            <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password">
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button type="submit" loading={busy} className="w-full">
            Sign in
          </Button>
        </form>
        <div className="mt-8">
          <div className="mb-2 text-xs font-medium tracking-wide text-slate-400 uppercase">Demo accounts (password demo1234)</div>
          <div className="grid grid-cols-1 gap-1.5">
            {DEMO.map((d) => (
              <button
                key={d.email}
                onClick={(e) => submit(e, { email: d.email, password: 'demo1234' })}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm hover:border-brand-400 hover:bg-brand-50"
              >
                <span className="font-medium text-slate-700">{d.label}</span>
                <span className="block text-xs text-slate-400">{d.email}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </Shell>
  );
}

export function RegisterPage() {
  const { register, user } = useAuth();
  const navigate = useNavigate();
  const [orgType, setOrgType] = useState<'exporter' | 'provider'>('exporter');
  const [form, setForm] = useState({ orgName: '', name: '', email: '', password: '', phone: '', city: '', state: '', gstin: '', iec: '' });
  const [categories, setCategories] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { orgType, ...Object.fromEntries(Object.entries(form).filter(([, v]) => v)) };
      if (orgType === 'provider') body.categories = categories;
      await register(body);
      navigate('/settings');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      <form onSubmit={submit} className="w-full max-w-lg space-y-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Create your account</h1>
          <p className="mt-1 text-sm text-slate-500">
            Already registered?{' '}
            <Link to="/login" className="font-medium text-brand-700 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ['exporter', 'I am an exporter', 'Ship goods and coordinate partners', Building2],
              ['provider', 'I provide logistics services', 'Forwarding, customs, transport, warehousing…', Truck],
            ] as const
          ).map(([id, title, sub, Icon]) => (
            <button
              type="button"
              key={id}
              onClick={() => setOrgType(id)}
              className={cx('rounded-xl border p-3 text-left transition', orgType === id ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-100' : 'border-slate-200 bg-white hover:border-slate-300')}
            >
              <Icon className="mb-1 size-5 text-brand-700" />
              <div className="text-sm font-medium">{title}</div>
              <div className="text-xs text-slate-500">{sub}</div>
            </button>
          ))}
        </div>
        <ErrorBox error={error} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Company name" className="sm:col-span-2">
            <Input required value={form.orgName} onChange={set('orgName')} />
          </Field>
          <Field label="Your name">
            <Input required value={form.name} onChange={set('name')} />
          </Field>
          <Field label="Phone">
            <Input value={form.phone} onChange={set('phone')} />
          </Field>
          <Field label="Work email">
            <Input type="email" required value={form.email} onChange={set('email')} />
          </Field>
          <Field label="Password" hint="At least 8 characters">
            <Input type="password" required minLength={8} value={form.password} onChange={set('password')} />
          </Field>
          <Field label="City">
            <Select options={opt.cities} placeholder="Select city" value={form.city} onChange={set('city')} />
          </Field>
          <Field label="State">
            <Select options={opt.states} placeholder="Select state" value={form.state} onChange={set('state')} />
          </Field>
          <Field label="GSTIN">
            <Input value={form.gstin} onChange={set('gstin')} />
          </Field>
          <Field label="IEC (exporters)">
            <Input value={form.iec} onChange={set('iec')} />
          </Field>
        </div>
        {orgType === 'provider' && (
          <Field label="Services you offer">
            <ChipSelect options={SERVICE_CATEGORIES} value={categories} onChange={setCategories} />
          </Field>
        )}
        <Button type="submit" loading={busy} className="w-full">
          Create account
        </Button>
      </form>
    </Shell>
  );
}
