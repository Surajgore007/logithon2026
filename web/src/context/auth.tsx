import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, refreshSession, setSessionLostHandler, tokenStore } from '@/lib/api';

export interface Me {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  emailVerified: boolean;
  isDemo?: boolean;
  org: { id: string; name: string; kind: string; categories?: string[] | null; city: string | null; state: string | null };
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (input: Record<string, unknown>) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
}
const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const clear = useCallback(() => {
    tokenStore.set(null);
    setMe(null);
    qc.clear();
  }, [qc]);

  const reload = useCallback(async () => {
    try {
      setMe(await api<Me>('/auth/me'));
    } catch {
      clear();
    }
  }, [clear]);

  useEffect(() => {
    setSessionLostHandler(clear);
    // Restore the session from the HttpOnly refresh cookie (if any).
    void (async () => {
      if (await refreshSession()) await reload();
      setLoading(false);
    })();
  }, [clear, reload]);

  const accept = useCallback((res: { accessToken?: string; user?: Me; mfaRequired?: boolean }) => {
    if (!res.accessToken || !res.user) throw new Error(res.mfaRequired ? 'This account uses two-step sign-in, which this portal does not support.' : 'Unexpected sign-in response.');
    if (res.user.org.kind !== 'exporter') {
      tokenStore.set(null);
      throw new Error('This portal is for exporters. Customs Brokers and transporters open their workspace from the link the exporter sent them.');
    }
    tokenStore.set(res.accessToken);
    setMe(res.user);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      me,
      loading,
      login: async (email, password) => accept(await api('/auth/login', { body: { email, password } })),
      register: async (input) => accept(await api('/auth/register', { body: input })),
      logout: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
        clear();
      },
      reload,
    }),
    [me, loading, accept, clear, reload],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
