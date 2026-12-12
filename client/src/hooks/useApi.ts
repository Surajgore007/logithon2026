import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useSocketEvent, type ChangedEvent } from '@/context/realtime';

interface Options {
  /** Refetch when a realtime "changed" event matches. `true` reloads on any change. */
  live?: boolean | ((e: ChangedEvent) => boolean);
}

/** Fetch JSON from the API, with reload and optional realtime refresh. Pass null to skip. */
export function useApi<T>(path: string | null, opts: Options = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);

  const load = useCallback(
    async (silent = false) => {
      if (!path) return;
      const id = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const res = await api<T>(path);
        if (id === seq.current) {
          setData(res);
          setError(null);
        }
      } catch (e) {
        if (id === seq.current) setError(errorMessage(e));
      } finally {
        if (id === seq.current) setLoading(false);
      }
    },
    [path],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useSocketEvent('changed', (e: ChangedEvent) => {
    const match = typeof opts.live === 'function' ? opts.live(e) : opts.live;
    if (!match) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(true), 250);
  });

  return { data, error, loading, reload: () => load(true), setData };
}
