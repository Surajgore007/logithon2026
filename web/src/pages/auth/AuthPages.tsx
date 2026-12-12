import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/context/auth';
import { api, errorMessage } from '@/lib/api';
import { Button, Field, Input, Notice } from '@/components/ui';

function Shell({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="mb-6 flex items-center gap-2 font-semibold text-slate-900">
        <span className="grid size-8 place-items-center rounded bg-slate-900 text-xs text-white">SC</span>
        Shipment Control Room
      </div>
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
        <div className="mt-5">{children}</div>
      </div>
      {footer && <div className="mt-4 text-sm text-slate-600">{footer}</div>}
      <p className="mt-8 max-w-md text-center text-xs text-slate-500">
        For Indian exporters and their Customs Brokers. Not affiliated with CBIC, Indian Customs or ICEGATE. <Link to="/privacy" className="underline">Privacy notice</Link>
      </p>
    </div>
  );
}

const fd = (e: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;

export function Login() {
  const { me, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (me) return <Navigate to={loc.state?.from ?? '/'} replace />;
  return (
    <Shell title="Sign in" subtitle="Exporter account" footer={<>New here? <Link to="/register" className="font-medium underline">Create an exporter account</Link></>}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const v = fd(e);
          setBusy(true);
          setErr(null);
          try {
            await login(v.email!, v.password!);
            nav(loc.state?.from ?? '/', { replace: true });
          } catch (x) {
            setErr(errorMessage(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        {err && <Notice tone="danger">{err}</Notice>}
        <Field label="Email">{(id) => <Input id={id} name="email" type="email" autoComplete="email" required />}</Field>
        <Field label="Password">{(id) => <Input id={id} name="password" type="password" autoComplete="current-password" required />}</Field>
        <Button type="submit" loading={busy} className="w-full">
          Sign in
        </Button>
        <p className="text-center text-sm">
          <Link to="/forgot-password" className="text-slate-600 underline">
            Forgot your password?
          </Link>
        </p>
        <p className="text-center text-xs text-slate-500">Customs Broker or transporter? Open the link the exporter sent you – you do not need an account.</p>
      </form>
    </Shell>
  );
}

export function Register() {
  const { me, register } = useAuth();
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (me) return <Navigate to="/" replace />;
  return (
    <Shell title="Create an exporter account" subtitle="You can add IEC, GSTIN and address later in Company profile." footer={<>Already registered? <Link to="/login" className="font-medium underline">Sign in</Link></>}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const v = fd(e);
          setBusy(true);
          setErr(null);
          try {
            await register({
              orgKind: 'exporter', orgName: v.orgName, name: v.name, email: v.email, phone: v.phone || undefined, password: v.password,
              city: v.city, state: v.state, categories: [], consent: v.consent === 'on', locale: 'en',
            });
            nav('/', { replace: true });
          } catch (x) {
            setErr(errorMessage(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        {err && <Notice tone="danger">{err}</Notice>}
        <Field label="Business / legal name" required>{(id) => <Input id={id} name="orgName" required minLength={2} autoComplete="organization" />}</Field>
        <Field label="Your name" required>{(id) => <Input id={id} name="name" required minLength={2} autoComplete="name" />}</Field>
        <Field label="Business email" required hint="We send a confirmation link to this address.">{(id) => <Input id={id} name="email" type="email" required autoComplete="email" />}</Field>
        <Field label="Business phone">{(id) => <Input id={id} name="phone" type="tel" autoComplete="tel" />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="City" required>{(id) => <Input id={id} name="city" required autoComplete="address-level2" />}</Field>
          <Field label="State" required>{(id) => <Input id={id} name="state" required autoComplete="address-level1" />}</Field>
        </div>
        <Field label="Password" required hint="At least 10 characters.">{(id) => <Input id={id} name="password" type="password" required minLength={10} autoComplete="new-password" />}</Field>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="consent" required className="mt-1" />
          <span>
            I have read the <Link to="/privacy" target="_blank" className="underline">privacy notice</Link> and agree that the shipment details and documents I enter are stored to coordinate with the partners I work with on each shipment.
          </span>
        </label>
        <Button type="submit" loading={busy} className="w-full">
          Create account
        </Button>
      </form>
    </Shell>
  );
}

export function ForgotPassword() {
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Shell title="Reset your password" footer={<Link to="/login" className="underline">Back to sign in</Link>}>
      {done ? (
        <Notice tone="success">{done}</Notice>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              const r = await api<{ message: string }>('/auth/forgot-password', { body: { email: fd(e).email } });
              setDone(r.message);
            } catch (x) {
              setErr(errorMessage(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          {err && <Notice tone="danger">{err}</Notice>}
          <Field label="Account email">{(id) => <Input id={id} name="email" type="email" required autoComplete="email" />}</Field>
          <Button type="submit" loading={busy} className="w-full">
            Send reset link
          </Button>
        </form>
      )}
    </Shell>
  );
}

/** Reads the one-time token from the query string, then removes it from the address bar. */
function useOneTimeToken() {
  const [params] = useSearchParams();
  const ref = useRef<string | null>(params.get('token'));
  useEffect(() => {
    if (params.get('token')) window.history.replaceState(null, '', window.location.pathname);
  }, [params]);
  return ref.current;
}

export function ResetPassword() {
  const token = useOneTimeToken();
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!token) return <Shell title="Reset link missing"><Notice tone="warning">Open the link from the reset email again, or <Link to="/forgot-password" className="underline">request a new one</Link>.</Notice></Shell>;
  return (
    <Shell title="Choose a new password">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const v = fd(e);
          if (v.password !== v.confirm) return setErr('The two passwords do not match.');
          setBusy(true);
          setErr(null);
          try {
            await api('/auth/reset-password', { body: { token, password: v.password } });
            nav('/login', { replace: true });
          } catch (x) {
            setErr(errorMessage(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        {err && <Notice tone="danger">{err}</Notice>}
        <Field label="New password" hint="At least 10 characters.">{(id) => <Input id={id} name="password" type="password" minLength={10} required autoComplete="new-password" />}</Field>
        <Field label="Repeat new password">{(id) => <Input id={id} name="confirm" type="password" minLength={10} required autoComplete="new-password" />}</Field>
        <Button type="submit" loading={busy} className="w-full">
          Save password
        </Button>
      </form>
    </Shell>
  );
}

export function VerifyEmail() {
  const token = useOneTimeToken();
  const { reload, me } = useAuth();
  const [state, setState] = useState<'working' | 'ok' | 'failed'>(token ? 'working' : 'failed');
  const [msg, setMsg] = useState('');
  const ran = useRef(false);
  useEffect(() => {
    if (!token || ran.current) return;
    ran.current = true;
    api('/auth/verify-email', { body: { token } })
      .then(async () => {
        setState('ok');
        if (me) await reload();
      })
      .catch((e) => {
        setState('failed');
        setMsg(errorMessage(e));
      });
  }, [token, me, reload]);
  return (
    <Shell title="Confirm email address">
      {state === 'working' && <p className="text-sm text-slate-600">Confirming…</p>}
      {state === 'ok' && <Notice tone="success" title="Email confirmed">You can now create shipments and invite your Customs Broker. <Link className="underline" to="/">Continue</Link></Notice>}
      {state === 'failed' && <Notice tone="danger" title="The link could not be used">{msg || 'The link is missing or incomplete.'} You can request a new link from the banner after signing in.</Notice>}
    </Shell>
  );
}
