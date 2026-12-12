import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { Empty, ErrorState, Notice, Spinner } from '@/components/ui';

interface Row {
  id: string;
  channel: string;
  to: string;
  subject: string | null;
  body: string;
  status: string;
  createdAt: string;
}

/** Development only. In production the server returns 404 for this endpoint. */
export function DevOutbox() {
  const q = useQuery({ queryKey: ['dev-outbox'], queryFn: () => api<Row[]>('/platform/dev-outbox', { anonymous: true }), refetchInterval: 5000 });
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="text-xl font-semibold text-slate-900">Development outbox</h1>
      <div className="mt-3">
        <Notice tone="warning">No email server is configured, so these messages were <b>not sent</b>. They are shown here only on a development server so that invitation links and one-time codes can be tested. This page is disabled in production.</Notice>
      </div>
      <div className="mt-6 space-y-3">
        {q.isLoading && <Spinner />}
        {q.isError && <ErrorState error={q.error} />}
        {q.data?.length === 0 && <Empty title="No messages yet" />}
        {q.data?.map((m) => (
          <article key={m.id} className="rounded-md border border-slate-200 bg-white p-3">
            <p className="text-xs text-slate-500">
              {fmtDateTime(m.createdAt)} · {m.channel} to {m.to} · {m.status}
            </p>
            {m.subject && <p className="mt-1 text-sm font-medium text-slate-900">{m.subject}</p>}
            <pre className="mt-2 text-xs break-words whitespace-pre-wrap text-slate-700">{m.body}</pre>
          </article>
        ))}
      </div>
    </div>
  );
}
