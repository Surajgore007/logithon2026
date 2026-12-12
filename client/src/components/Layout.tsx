import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Bell,
  Boxes,
  ClipboardList,
  FileStack,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Plug,
  Search,
  Settings,
  ShieldCheck,
  Ship,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useRealtime } from '@/context/realtime';
import { cx, VerifiedMark } from './ui';
import { Toasts } from './Toasts';

export function Layout() {
  const { org, user, logout, isProvider, isAdmin } = useAuth();
  const { unreadNotifications, connected } = useRealtime();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  const nav = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
    { to: '/shipments', label: 'Shipments', icon: Ship },
    { to: '/requests', label: isProvider ? 'Opportunities' : 'Service Requests', icon: FileStack },
    { to: '/tasks', label: 'Tasks', icon: ClipboardList },
    { to: '/directory', label: 'Partner Directory', icon: Search },
    { to: '/messages', label: 'Messages', icon: MessageSquare },
    { to: '/integrations', label: 'Integrations', icon: Plug },
    { to: '/settings', label: 'Settings', icon: Settings },
    ...(isAdmin ? [{ to: '/admin', label: 'Admin', icon: ShieldCheck }] : []),
  ];

  const sidebar = (
    <nav className="flex h-full flex-col">
      <Link to="/" className="flex items-center gap-2 px-5 py-5" onClick={() => setOpen(false)}>
        <div className="rounded-lg bg-brand-700 p-1.5 text-white">
          <Boxes className="size-5" />
        </div>
        <div>
          <div className="text-base font-bold text-slate-900">LogiConnect</div>
          <div className="text-[10px] tracking-wider text-slate-400 uppercase">Export collaboration</div>
        </div>
      </Link>
      <div className="flex-1 space-y-0.5 px-3">
        {nav.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            onClick={() => setOpen(false)}
            className={({ isActive }) =>
              cx(
                'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition',
                isActive ? 'bg-brand-50 text-brand-800' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )
            }
          >
            <n.icon className="size-4" />
            {n.label}
          </NavLink>
        ))}
      </div>
      <div className="border-t border-slate-200 p-4">
        <div className="flex items-center gap-1 text-sm font-medium text-slate-800">
          <span className="truncate">{org?.name}</span>
          <VerifiedMark verified={!!org?.verified} />
        </div>
        <div className="truncate text-xs text-slate-500">
          {user?.name} · {org?.type}
        </div>
        <button
          onClick={() => {
            logout();
            navigate('/login');
          }}
          className="mt-3 flex items-center gap-1.5 text-xs text-slate-500 hover:text-rose-600"
        >
          <LogOut className="size-3.5" /> Sign out
        </button>
      </div>
    </nav>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden w-60 shrink-0 border-r border-slate-200 bg-white lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-0 bg-slate-900/30" />
          <aside className="relative h-full w-64 bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <button className="absolute top-4 right-3 p-1 text-slate-400" onClick={() => setOpen(false)}>
              <X className="size-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
          <button className="rounded p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden" onClick={() => setOpen(true)}>
            <Menu className="size-5" />
          </button>
          <div className="hidden items-center gap-1.5 text-xs text-slate-400 lg:flex">
            <span className={cx('size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-slate-300')} />
            {connected ? 'Live updates on' : 'Connecting…'}
          </div>
          <Link to="/notifications" className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100" title="Notifications">
            <Bell className="size-5" />
            {unreadNotifications > 0 && (
              <span className="absolute top-0.5 right-0.5 flex min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                {unreadNotifications > 99 ? '99+' : unreadNotifications}
              </span>
            )}
          </Link>
        </header>
        <main className="scrollbar-thin flex-1 overflow-y-auto">
          <div className="mx-auto max-w-7xl p-4 sm:p-6">
            <Outlet />
          </div>
        </main>
      </div>
      <Toasts />
    </div>
  );
}
