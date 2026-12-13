import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, LogOut, Menu, X } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { api } from '@/lib/api';
import { LIVE_MS } from '@/lib/hooks';
import { timeAgo } from '@/lib/format';
import { CargoSyncMark, cx } from './ui';

interface Notification {
  id: string;
  type: string;
  severity: string;
  title: string;
  body: string | null;
  link: string | null;
  shipmentId: string | null;
  readAt: string | null;
  createdAt: string;
}

const TAB_TARGETS: Record<string, string> = {
  documents: 'documents',
  plan: 'customs',
  tasks: 'activity',
  queries: 'requests',
  info: 'conversations',
  handovers: 'transport',
  partners: 'broker',
  exceptions: 'activity',
  promises: 'trust',
};

function notificationTarget(n: Notification) {
  const text = `${n.title} ${n.body ?? ''}`.toLowerCase();
  const conversation = /message|clarification|issue|request|query|reply/.test(text);
  if (n.type === 'document') return 'documents';
  if (n.type === 'milestone') return 'customs';
  if (n.type === 'transporter') return conversation ? 'conversations' : 'transport';
  if (n.type === 'warehouse') return conversation ? 'conversations' : 'warehouse';
  if (n.type === 'forwarder') return conversation ? 'conversations' : 'forwarder';
  if (n.type === 'partner') {
    if (/transport|truck|driver/.test(text)) return 'transport';
    if (/warehouse|cfs/.test(text)) return 'warehouse';
    if (/forwarder|carrier/.test(text)) return 'forwarder';
    return 'broker';
  }
  if (n.type === 'message') return 'conversations';
  if (n.type === 'customs_broker' && /request|query|respond|action needed/.test(text)) return 'requests';
  if (n.type === 'customs_broker' || n.type === 'task' || n.type === 'exception') return 'activity';
  return null;
}

function notificationHref(n: Notification) {
  if (!n.link) return n.shipmentId ? `/shipments/${n.shipmentId}#${notificationTarget(n) ?? 'activity'}` : null;
  if (!n.link.startsWith('/') || n.link.startsWith('//')) return null;
  const url = new URL(n.link, window.location.origin);
  if (url.origin !== window.location.origin) return null;

  const shipmentPath = /^\/shipments\/([^/]+)$/.exec(url.pathname);
  if (shipmentPath) {
    const tab = url.searchParams.get('tab');
    const target = (tab && tab !== 'partners' ? TAB_TARGETS[tab] : undefined) || notificationTarget(n) || url.hash.slice(1);
    if (target) url.hash = target;
    return `${url.pathname}${url.search}${url.hash}`;
  }

  const supported = ['/messages', '/shipments', '/company', '/insights', '/integrations'];
  if (supported.includes(url.pathname) || /^\/shipments\/[^/]+\/edit$/.test(url.pathname)) {
    return `${url.pathname}${url.search}${url.hash}`;
  }

  if (n.shipmentId) return `/shipments/${n.shipmentId}#${notificationTarget(n) ?? 'activity'}`;
  if (url.pathname === '/settings/company') return '/company';
  return '/';
}

const exporterNav = [
  { to: '/', label: 'Overview', end: true },
  { to: '/shipments', label: 'Shipments' },
  { to: '/messages', label: 'Messages' },
  { to: '/insights', label: 'Insights' },
  { to: '/integrations', label: 'Integrations' },
  { to: '/company', label: 'Company profile' },
];

export function ExporterLayout() {
  const { me, logout } = useAuth();
  const nav = exporterNav;
  const [menu, setMenu] = useState(false);
  return (
    <div className="min-h-full bg-[#f4f1e9]">
      <header className="sticky top-0 z-30 border-b border-[#12314f]/12 bg-[#f4f1e9]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-5 px-4 sm:px-6">
          <Link to="/" aria-label="CargoSync home">
            <CargoSyncMark size="sm" />
          </Link>
          <nav className="hidden items-center gap-1.5 md:flex" aria-label="Main">
            {nav.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  cx(
                    'rounded-full px-3.5 py-1.5 text-xs font-semibold transition',
                    isActive ? 'bg-[#12314f] text-[#fbf9f3]' : 'text-[#41525f] hover:bg-[#12314f]/[0.07] hover:text-[#12314f]',
                  )
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <Notifications base="/cr" />
            <div className="hidden text-right text-xs leading-tight sm:block">
              <div className="font-semibold text-[#0a1e32]">{me?.name}</div>
              <div className="text-[#708090]">{me?.org.name}</div>
            </div>
            <button type="button" onClick={() => void logout()} className="hidden rounded-full p-2 text-[#41525f] transition hover:bg-[#12314f]/10 hover:text-[#12314f] md:block" title="Sign out" aria-label="Sign out">
              <LogOut className="size-4" />
            </button>
            <button type="button" className="rounded-full p-2 text-[#12314f] hover:bg-[#12314f]/10 md:hidden" onClick={() => setMenu(!menu)} aria-label="Menu" aria-expanded={menu}>
              {menu ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </div>
        </div>
        {menu && (
          <nav className="border-t border-[#12314f]/10 bg-[#fbf9f3] px-4 py-2 md:hidden" aria-label="Main">
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} onClick={() => setMenu(false)} className="block rounded-xl px-3 py-2 text-sm font-medium text-[#15242e] hover:bg-[#12314f]/[0.06]">
                {n.label}
              </NavLink>
            ))}
            <button type="button" onClick={() => void logout()} className="block w-full rounded-xl px-3 py-2 text-left text-sm font-medium text-[#41525f] hover:bg-[#12314f]/[0.06]">
              Sign out
            </button>
          </nav>
        )}
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {me?.isDemo && (
          <p role="note" className="mb-5 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Demo account – the company, partners, shipments and documents here are fictional sample data, not real customer activity. Partner contacts use example addresses that cannot receive email.
          </p>
        )}
        <Outlet />
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-8 text-xs text-slate-500">
        This platform records coordination between you and your logistics partners. It does not file Shipping Bills, connect to ICEGATE or issue customs decisions. <Link to="/privacy" className="underline">Privacy notice</Link>
      </footer>
    </div>
  );
}

function Notifications({ base }: { base: string }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api<Notification[]>(`${base}/notifications`), refetchInterval: LIVE_MS });
  const read = useMutation({ mutationFn: () => api(`${base}/notifications/read`, { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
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
            {q.data?.length === 0 && <li className="px-3 py-4 text-sm text-slate-500">No notifications yet. Updates from your shipment partners will appear here.</li>}
            {q.data?.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  className={cx('block w-full border-b border-slate-100 px-3 py-2 text-left hover:bg-slate-50', !n.readAt && 'bg-blue-50/50')}
                  onClick={() => {
                    setOpen(false);
                    const href = notificationHref(n);
                    if (href) nav(href);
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
