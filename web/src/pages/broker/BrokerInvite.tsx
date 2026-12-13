import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { Button, CargoSyncMark, Field, Input, Notice, Spinner } from '@/components/ui';

/** The same link → emailed code → restricted session flow serves Customs Brokers and road transporters. */
const KINDS = {
  broker: { key: 'broker-invite-token', path: '/invite', api: '/broker-access', home: '/broker', title: 'Customs Broker workspace' },
  transporter: { key: 'transport-invite-token', path: '/transport-invite', api: '/transport-access', home: '/transport', title: 'Transporter workspace' },
  warehouse: { key: 'warehouse-invite-token', path: '/warehouse-invite', api: '/warehouse-access', home: '/warehouse', title: 'Warehouse / CFS workspace' },
  forwarder: { key: 'forwarder-invite-token', path: '/forwarder-invite', api: '/forwarder-access', home: '/forwarder', title: 'Forwarder / Carrier workspace' },
} as const;
type Kind = keyof typeof KINDS;

/**
 * Invitation entry. The token arrives in the URL fragment (#…), which is never sent to a server.
 * We move it to sessionStorage and clean the address bar immediately, so it does not stay in
 * browser history. Shipment information is only shown after the one-time email code is verified.
 */
function takeToken(kind: Kind): string | null {
  const { key, path } = KINDS[kind];
  const fromHash = window.location.hash.replace(/^#/, '').trim();
  if (fromHash) {
    sessionStorage.setItem(key, fromHash);
    window.history.replaceState(null, '', path);
    return fromHash;
  }
  return sessionStorage.getItem(key);
}

export function BrokerInvite({ kind = 'broker' }: { kind?: Kind }) {
  const K = KINDS[kind];
  const [token] = useState(() => takeToken(kind));
  const nav = useNavigate();
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<{ sentTo: string; note: string | null; redirected?: boolean } | null>(null);
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', K.path);
  }, [K.path]);
  const open = useQuery({
    queryKey: ['invite-open', kind],
    queryFn: () => api<{ sentTo: string; expiresAt: string; emailMode: string; redirected?: boolean }>(`${K.api}/open`, { body: { token }, anonymous: true }),
    enabled: !!token,
    retry: false,
    staleTime: Infinity,
  });
  const send = useMutation({
    mutationFn: () => api<{ sentTo: string; note: string | null; redirected?: boolean }>(`${K.api}/send-code`, { body: { token }, anonymous: true }),
    onSuccess: (r) => setSent(r),
    // A code sent moments ago (double click, page reload, slow email) is still valid: show the code box anyway.
    onError: (e) => {
      if (e instanceof ApiError && e.status === 429 && open.data) setSent({ sentTo: open.data.sentTo, note: null, redirected: open.data.redirected });
    },
  });
  const verify = useMutation({
    mutationFn: () => api(`${K.api}/verify`, { body: { token, code: code.trim() }, anonymous: true }),
    onSuccess: () => {
      sessionStorage.removeItem(K.key);
      nav(K.home, { replace: true });
    },
  });

  return (
    <div className="flex min-h-full flex-col items-center justify-center bg-[#f4f1e9] px-4 py-10">
      <div className="mb-6 flex flex-col items-center gap-1.5">
        <CargoSyncMark />
        <span className="mono-label text-[10px] text-[#708090]">{K.title}</span>
      </div>
      <div className="w-full max-w-md rounded-2xl border border-[#12314f]/12 bg-[#fbf9f3] p-6 shadow-[0_12px_32px_-16px_rgba(21,36,46,0.16)]">
        {!token && (
          <Notice tone="warning" title="Invitation link needed">
            Open the complete link from the invitation email you received from the exporter. If you were signed in before, your session may have ended – open the invitation link again.
          </Notice>
        )}
        {token && open.isLoading && <Spinner label="Checking your invitation…" />}
        {token && open.isError && (
          <Notice tone="danger" title={open.error instanceof ApiError && open.error.status === 410 ? 'This invitation can no longer be used' : 'Invitation not valid'}>
            {errorMessage(open.error)}
          </Notice>
        )}
        {open.data && (
          <div className="space-y-4">
            <div>
              <h1 className="text-lg font-semibold text-slate-900">
                {kind === 'broker' ? 'You have been invited to a shipment' : kind === 'warehouse' ? 'You have a Warehouse / CFS assignment' : kind === 'forwarder' ? 'You have a freight booking request' : 'You have a transport request'}
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                {open.data.redirected ? (
                  <>
                    To protect the exporter&apos;s documents we send a one-time code by email. This server is in email test mode, so every code goes to the platform inbox <b>{open.data.sentTo}</b>.
                  </>
                ) : (
                  <>
                    To protect the exporter&apos;s documents, we first confirm that you have access to the invited email address <b>{open.data.sentTo}</b>.
                  </>
                )}{' '}
                The invitation is valid until {fmtDateTime(open.data.expiresAt)}.
              </p>
            </div>
            {!sent ? (
              <>
                {send.isError && <Notice tone="danger">{errorMessage(send.error)}</Notice>}
                <Button className="w-full" onClick={() => send.mutate()} loading={send.isPending}>
                  Email me a one-time code
                </Button>
                <button type="button" className="w-full text-center text-sm text-[#12314f] underline" onClick={() => setSent({ sentTo: open.data.sentTo, note: null, redirected: open.data.redirected })}>
                  I already have a code
                </button>
              </>
            ) : (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  verify.mutate();
                }}
              >
                <Notice tone={sent.note ? 'warning' : 'success'}>
                  {sent.note ?? `A 6-digit code was sent to ${sent.sentTo}${sent.redirected ? ' (email test mode inbox)' : ''}. It is valid for 10 minutes – the latest code is the one that works.`}
                  {sent.note && (
                    <>
                      {' '}
                      <a href="/dev-outbox" target="_blank" rel="noreferrer" className="underline">
                        Open the development outbox
                      </a>
                    </>
                  )}
                </Notice>
                {verify.isError && <Notice tone="danger">{errorMessage(verify.error)}</Notice>}
                <Field label="One-time code">
                  {(id) => <Input id={id} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="6 digits" required className="text-center text-lg tracking-widest" />}
                </Field>
                <Button type="submit" className="w-full" loading={verify.isPending} disabled={code.length !== 6}>
                  Open workspace
                </Button>
                <Button variant="ghost" className="w-full" onClick={() => send.mutate()} loading={send.isPending}>
                  Send a new code
                </Button>
                {send.isError && <Notice tone={send.error instanceof ApiError && send.error.status === 429 ? 'warning' : 'danger'}>{errorMessage(send.error)}</Notice>}
              </form>
            )}
            <p className="text-xs text-slate-500">
              {kind === 'broker'
                ? 'This workspace gives access to one shipment only. It does not replace the client authorisation you are required to obtain under the Customs Brokers Licensing Regulations.'
                : 'No account or password is needed. This link gives access to one assignment only.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
