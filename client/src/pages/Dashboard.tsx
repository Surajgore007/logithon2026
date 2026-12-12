import { Link } from 'react-router-dom';
import { AlertOctagon, AlertTriangle, CalendarClock, ClipboardList, FileCheck2, FileStack, Inbox, Plus, Ship, Trophy, Users } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useApi } from '@/hooks/useApi';
import { categoryLabel } from '@/lib/meta';
import { fmtDateTime, fmtMoney, isOverdue, timeAgo } from '@/lib/format';
import type { Notification, Shipment, Task } from '@/lib/types';
import { Button, Card, Empty, ErrorBox, PageHeader, Progress, Spinner, Stat, StatusBadge, cx } from '@/components/ui';

interface DashboardData {
  role: 'exporter' | 'provider';
  kpis: Record<string, number | null>;
  shipments: Shipment[];
  upcoming: { id: string; label: string; ref: string; shipment_id: string; planned_at: string; status: string; owner_role: string }[];
  exceptions: Notification[];
  pendingQuotes?: { id: string; ref: string; title: string; category: string; quote_count: number; best_amount: number | null; best_currency: string | null }[];
  attentionTasks?: (Task & { shipment_ref: string })[];
  myTasks?: (Task & { shipment_ref: string; exporter_name: string })[];
  invitations?: { id: string; ref: string; title: string; category: string; exporter_name: string; invite_status: string; match_score: number | null; needed_by: string | null }[];
}

export function DashboardPage() {
  const { org, user } = useAuth();
  const { data, error, loading } = useApi<DashboardData>('/dashboard', { live: true });
  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorBox error={error} />;
  const k = data.kpis;
  const exporter = data.role === 'exporter';

  return (
    <>
      <PageHeader
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${user?.name.split(' ')[0]}`}
        subtitle={`${org?.name} · control tower`}
        actions={
          exporter ? (
            <>
              <Link to="/requests/new">
                <Button variant="secondary" icon={<FileStack className="size-4" />}>
                  Request a service
                </Button>
              </Link>
              <Link to="/shipments/new">
                <Button icon={<Plus className="size-4" />}>New shipment</Button>
              </Link>
            </>
          ) : (
            <Link to="/requests">
              <Button icon={<Inbox className="size-4" />}>View opportunities</Button>
            </Link>
          )
        }
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {exporter ? (
          <>
            <Stat label="Active shipments" value={k.activeShipments} icon={<Ship className="size-5" />} tone="brand" hint={`${k.inTransit} in transit`} />
            <Stat label="Quotes to review" value={k.quotesToReview} icon={<FileStack className="size-5" />} tone="sky" hint={`${k.openRequests} open requests`} />
            <Stat label="Delayed milestones" value={k.delayedMilestones} icon={<AlertOctagon className="size-5" />} tone={k.delayedMilestones ? 'rose' : 'slate'} hint={`${k.overdueTasks} overdue tasks`} />
            <Stat label="Documents to review" value={k.docsToReview} icon={<FileCheck2 className="size-5" />} tone="amber" hint={`${k.partners} partners engaged`} />
          </>
        ) : (
          <>
            <Stat label="Open tasks" value={k.openTasks} icon={<ClipboardList className="size-5" />} tone="brand" hint={`${k.unacknowledged} awaiting acknowledgement`} />
            <Stat label="Overdue tasks" value={k.overdueTasks} icon={<AlertTriangle className="size-5" />} tone={k.overdueTasks ? 'rose' : 'slate'} />
            <Stat label="New quote invitations" value={k.newInvitations} icon={<Inbox className="size-5" />} tone="sky" hint={`${k.openQuotes} quotes pending`} />
            <Stat label="Win rate" value={k.winRate === null ? '—' : `${k.winRate}%`} icon={<Trophy className="size-5" />} tone="emerald" hint={`${k.activeShipments} active shipments`} />
          </>
        )}
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Card title="Active shipments" action={<Link to="/shipments" className="text-xs font-medium text-brand-700">View all</Link>} bodyClass="p-0">
            {data.shipments.length ? (
              <ul className="divide-y divide-slate-100">
                {data.shipments.map((s) => {
                  const pct = s.milestones_total ? Math.round(((s.milestones_done ?? 0) / s.milestones_total) * 100) : 0;
                  return (
                    <li key={s.id}>
                      <Link to={`/shipments/${s.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-slate-50">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-brand-700">{s.ref}</span>
                            <StatusBadge status={s.status} />
                            {!!s.delayed_count && <StatusBadge status="delayed" label={`${s.delayed_count} delayed`} />}
                          </div>
                          <div className="truncate text-sm font-medium text-slate-800">{s.title}</div>
                          <div className="truncate text-xs text-slate-500">
                            {s.origin_city ?? '—'} → {s.destination_country ?? '—'} · Next: {s.next_milestone ?? 'complete'}
                            {!exporter && ` · ${s.exporter_name}`}
                          </div>
                        </div>
                        <div className="w-28 shrink-0">
                          <div className="mb-1 text-right text-xs text-slate-500">{pct}%</div>
                          <Progress value={pct} tone={s.delayed_count ? 'rose' : 'brand'} />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <Empty title="No active shipments" body={exporter ? 'Create a shipment or award a quote to start collaborating.' : 'Win a quote or get added to a shipment by an exporter.'} />
            )}
          </Card>

          {exporter ? (
            <Card title="Needs your attention" bodyClass="p-0">
              {data.attentionTasks?.length ? (
                <TaskRows tasks={data.attentionTasks} who={(t) => t.assignee_name ?? ''} />
              ) : (
                <Empty title="Nothing blocked or overdue" body="Your partners are on track." />
              )}
            </Card>
          ) : (
            <Card title="My open tasks" action={<Link to="/tasks" className="text-xs font-medium text-brand-700">All tasks</Link>} bodyClass="p-0">
              {data.myTasks?.length ? <TaskRows tasks={data.myTasks} who={(t) => t.exporter_name} /> : <Empty title="No open tasks" />}
            </Card>
          )}
        </div>

        <div className="space-y-5">
          <Card title="Exceptions & alerts" action={<Link to="/notifications" className="text-xs font-medium text-brand-700">All</Link>} bodyClass="p-0">
            {data.exceptions.length ? (
              <ul className="divide-y divide-slate-100">
                {data.exceptions.map((n) => (
                  <li key={n.id}>
                    <Link to={n.link ?? '/notifications'} className="flex gap-2 px-4 py-2.5 hover:bg-slate-50">
                      {n.severity === 'critical' ? <AlertOctagon className="mt-0.5 size-4 shrink-0 text-rose-600" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />}
                      <div className="min-w-0">
                        <div className="text-sm text-slate-800">{n.title}</div>
                        <div className="text-xs text-slate-400">{timeAgo(n.created_at)}</div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No open exceptions" />
            )}
          </Card>

          {exporter ? (
            <Card title="Open requests" action={<Link to="/requests" className="text-xs font-medium text-brand-700">All</Link>} bodyClass="p-0">
              {data.pendingQuotes?.length ? (
                <ul className="divide-y divide-slate-100">
                  {data.pendingQuotes.map((r) => (
                    <li key={r.id}>
                      <Link to={`/requests/${r.id}`} className="block px-4 py-2.5 hover:bg-slate-50">
                        <div className="truncate text-sm font-medium">{r.title}</div>
                        <div className="text-xs text-slate-500">
                          {categoryLabel(r.category)} · {r.quote_count} quote{r.quote_count === 1 ? '' : 's'}
                          {r.best_amount ? ` · best ${fmtMoney(r.best_amount, r.best_currency ?? 'INR')}` : ''}
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No open requests" action={<Link to="/requests/new"><Button size="sm">Request a service</Button></Link>} />
              )}
            </Card>
          ) : (
            <Card title="Quote invitations" bodyClass="p-0">
              {data.invitations?.length ? (
                <ul className="divide-y divide-slate-100">
                  {data.invitations.map((r) => (
                    <li key={r.id}>
                      <Link to={`/requests/${r.id}`} className="block px-4 py-2.5 hover:bg-slate-50">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{r.title}</span>
                          {r.invite_status === 'invited' && <StatusBadge status="open" label="New" />}
                        </div>
                        <div className="text-xs text-slate-500">
                          {r.exporter_name} · {categoryLabel(r.category)}
                          {r.match_score ? ` · ${r.match_score}% fit` : ''}
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No pending invitations" />
              )}
            </Card>
          )}

          <Card title={<span className="flex items-center gap-1.5"><CalendarClock className="size-4" /> Next 7 days</span>} bodyClass="p-0">
            {data.upcoming.length ? (
              <ul className="divide-y divide-slate-100">
                {data.upcoming.map((m) => (
                  <li key={m.id}>
                    <Link to={`/shipments/${m.shipment_id}`} className="flex items-center justify-between gap-2 px-4 py-2 hover:bg-slate-50">
                      <div className="min-w-0">
                        <div className="truncate text-sm">{m.label}</div>
                        <div className="text-xs text-slate-400">
                          {m.ref} · {categoryLabel(m.owner_role)}
                        </div>
                      </div>
                      <div className={cx('shrink-0 text-xs', m.status === 'delayed' || isOverdue(m.planned_at) ? 'font-medium text-rose-600' : 'text-slate-500')}>
                        {fmtDateTime(m.planned_at)}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="Nothing scheduled" icon={<Users className="size-8" />} />
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function TaskRows<T extends Task & { shipment_ref: string }>({ tasks, who }: { tasks: T[]; who: (t: T) => string }) {
  return (
    <ul className="divide-y divide-slate-100">
      {tasks.map((t) => (
        <li key={t.id}>
          <Link to={`/shipments/${t.shipment_id}?tab=tasks`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-slate-50">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{t.title}</div>
              <div className="truncate text-xs text-slate-500">
                {t.shipment_ref} · {who(t)}
                {t.blocked_reason && <span className="text-rose-600"> · {t.blocked_reason}</span>}
              </div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge status={t.status} />
              <span className={cx('text-[11px]', isOverdue(t.due_at) ? 'font-medium text-rose-600' : 'text-slate-400')}>{t.due_at ? `due ${fmtDateTime(t.due_at)}` : ''}</span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
