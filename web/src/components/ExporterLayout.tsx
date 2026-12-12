import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, LogOut, Menu, X } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { api } from '@/lib/api';
import { LIVE_MS, usePlatformStatus } from '@/lib/hooks';
import { timeAgo } from '@/lib/format';
import { cx } from './ui';

interface Notification {
  id: string;
  severity: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

const nav = [
  { to: '/', label: 'Overview', end: true },
  { to: '/shipments', label: 'Shipments' },
  { to: '/company', label: 'Company profile' },
];

export function ExporterLayout() {
  const { me, logout } = useAuth();
  const [menu, setMenu] = useState(false);
  const status = usePlatformStatus().data;
  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
          <Link to="/" className="flex items-center gap-2 font-semibold text-slate-900">
            <span className="grid size-7 place-items-center rounded bg-slate-900 text-xs text-white">SC</span>
            <span className="hidden sm:inline">Shipment Control Room</span>
          </Link>
          <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx('rounded px-3 py-1.5 text-sm', isActive ? 'bg-slate-100 font-medium text-slate-900' : 'text-slate-600 hover:text-slate-900')}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Notifications />
            <div className="hidden text-right text-xs leading-tight sm:block">
              <div className="font-medium text-slate-800">{me?.name}</div>
              <div className="text-slate-500">{me?.org.name}</div>
            </div>
            <button type="button" onClick={() => void logout()} className="hidden rounded p-2 text-slate-600 hover:bg-slate-100 md:block" title="Sign out" aria-label="Sign out">
              <LogOut className="size-4" />
            </button>
            <button type="button" className="rounded p-2 md:hidden" onClick={() => setMenu(!menu)} aria-label="Menu" aria-expanded={menu}>
              {menu ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </div>
        </div>
        {menu && (
          <nav className="border-t border-slate-200 px-4 py-2 md:hidden" aria-label="Main">
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} onClick={() => setMenu(false)} className="block rounded px-2 py-2 text-sm text-slate-700 hover:bg-slate-50">
                {n.label}
              </NavLink>
            ))}
            <button type="button" onClick={() => void logout()} className="block w-full rounded px-2 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
              Sign out
            </button>
          </nav>
        )}
      </header>
      {status && status.environment !== 'production' && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs text-amber-900">
          Development server: emails are {status.email === 'smtp' ? 'sent by SMTP' : <>not sent but kept in the <a className="underline" href="/dev-outbox" target="_blank" rel="noreferrer">development outbox</a></>}; uploaded files are {status.malwareScanning === 'clamav' ? 'malware-scanned with ClamAV' : 'not malware-scanned'}.
        </div>
      )}
      {me && !me.emailVerified && <VerifyBanner />}
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-8 text-xs text-slate-500">
        This platform records coordination between you and your Customs Broker. It does not file Shipping Bills, connect to ICEGATE or issue customs decisions. <Link to="/privacy" className="underline">Privacy notice</Link>
      </footer>
    </div>
  );
}

function VerifyBanner() {
  const [sent, setSent] = useState(false);
  const m = useMutation({ mutationFn: () => api('/auth/resend-verification', { method: 'POST' }), onSuccess: () => setSent(true) });
  return (
    <div className="border-b border-blue-200 bg-blue-50 px-4 py-2 text-center text-sm text-blue-900">
      Please confirm your email address using the link we sent you.{' '}
      {sent ? 'A new link has been sent.' : (
        <button type="button" className="underline" onClick={() => m.mutate()} disabled={m.isPending}>
          Send the link again
        </button>
      )}
      {m.isError && <span className="ml-2 text-red-700">{(m.error as Error).message}</span>}
    </div>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api<Notification[]>('/cr/notifications'), refetchInterval: LIVE_MS });
  const read = useMutation({ mutationFn: () => api('/cr/notifications/read', { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = (q.data ?? []).filter((n) => !n.readAt).length;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="relative rounded p-2 text-slate-600 hover:bg-slate-100" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open}>
        <Bell className="size-4" />
        {unread > 0 && <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">{unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-md border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
            <span className="text-sm font-medium">Notifications</span>
            {unread > 0 && (
              <button type="button" className="text-xs text-slate-600 underline" onClick={() => read.mutate()}>
                Mark all read
              </button>
            )}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {q.isLoading && <li className="px-3 py-4 text-sm text-slate-500">Loading…</li>}
            {q.data?.length === 0 && <li className="px-3 py-4 text-sm text-slate-500">No notifications yet. Updates from your Customs Broker will appear here.</li>}
            {q.data?.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  className={cx('block w-full border-b border-slate-100 px-3 py-2 text-left hover:bg-slate-50', !n.readAt && 'bg-blue-50/50')}
                  onClick={() => {
                    setOpen(false);
                    if (n.link) nav(n.link);
                  }}
                >
                  <div className="flex items-start gap-2">
                    {n.severity === 'warning' && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-amber-500" aria-label="Action required" />}
                    <div className="min-w-0">
                      <p className="text-sm text-slate-900">{n.title}</p>
                      {n.body && <p className="line-clamp-2 text-xs text-slate-600">{n.body}</p>}
                      <p className="mt-0.5 text-xs text-slate-400">{timeAgo(n.createdAt)}</p>
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
