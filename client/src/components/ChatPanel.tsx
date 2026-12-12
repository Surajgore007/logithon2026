import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, HelpCircle, Send } from 'lucide-react';
import { useAuth } from '@/context/auth';
import { useSocketEvent } from '@/context/realtime';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { Message } from '@/lib/types';
import { Button, ErrorBox, Spinner, cx } from './ui';

interface ConversationPayload {
  conversation: { id: string; title: string; type: string; members: { id: string; name: string }[] };
  messages: Message[];
}

/** Realtime conversation thread with support for structured queries that can be resolved. */
export function ChatPanel({ conversationId, className, onRead }: { conversationId: string; className?: string; onRead?: () => void }) {
  const { org } = useAuth();
  const [data, setData] = useState<ConversationPayload | null>(null);
  const [text, setText] = useState('');
  const [asQuery, setAsQuery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const load = async () => {
    try {
      setData(await api<ConversationPayload>(`/conversations/${conversationId}`));
      onRead?.();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  useEffect(() => {
    setData(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => bottom.current?.scrollIntoView({ block: 'end' }), [data?.messages.length]);

  useSocketEvent('message', (p: { conversationId: string }) => {
    if (p.conversationId === conversationId) void load();
  });

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${conversationId}/messages`, { body: { body: text, kind: asQuery ? 'query' : 'message' } });
      setText('');
      setAsQuery(false);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resolve = async (id: string) => {
    await api(`/messages/${id}/resolve`, { method: 'POST' });
    await load();
  };

  return (
    <div className={cx('flex min-h-0 flex-col', className)}>
      <div className="scrollbar-thin min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {!data ? (
          <Spinner />
        ) : data.messages.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-400">No messages yet. Start the conversation.</div>
        ) : (
          data.messages.map((m) => {
            if (m.kind === 'system')
              return (
                <div key={m.id} className="text-center text-xs text-slate-400">
                  {m.body} · {fmtDateTime(m.created_at)}
                </div>
              );
            const mine = m.org_id === org?.id;
            return (
              <div key={m.id} className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
                <div
                  className={cx(
                    'max-w-[80%] rounded-2xl px-3.5 py-2 text-sm shadow-xs',
                    m.kind === 'query' ? 'border border-amber-300 bg-amber-50 text-slate-800' : mine ? 'bg-brand-700 text-white' : 'border border-slate-200 bg-white',
                  )}
                >
                  <div className={cx('mb-0.5 text-[11px]', mine && m.kind !== 'query' ? 'text-brand-100' : 'text-slate-500')}>
                    {m.author_label} · {fmtDateTime(m.created_at)}
                  </div>
                  {m.kind === 'query' && (
                    <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-amber-700 uppercase">
                      <HelpCircle className="size-3" /> Query {m.query_status === 'resolved' ? '· resolved' : '· open'}
                    </div>
                  )}
                  <div className="whitespace-pre-wrap">{m.body}</div>
                  {m.kind === 'query' &&
                    (m.query_status === 'open' ? (
                      <button onClick={() => resolve(m.id)} className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline">
                        <CheckCircle2 className="size-3.5" /> Mark resolved
                      </button>
                    ) : (
                      <div className="mt-1 text-[11px] text-emerald-700">Resolved by {m.resolved_by_label}</div>
                    ))}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottom} />
      </div>
      <form onSubmit={send} className="border-t border-slate-200 bg-white p-3">
        <ErrorBox error={error} />
        <div className="flex items-end gap-2">
          <textarea
            className="input min-h-[42px] resize-none"
            rows={1}
            placeholder={asQuery ? 'Describe the query that needs an answer…' : 'Write a message…'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(e);
              }
            }}
          />
          <Button type="submit" loading={busy} icon={<Send className="size-4" />}>
            Send
          </Button>
        </div>
        <label className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
          <input type="checkbox" checked={asQuery} onChange={(e) => setAsQuery(e.target.checked)} />
          Raise as a <b>query</b> (tracked until resolved, notifies all parties)
        </label>
      </form>
    </div>
  );
}
