import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, setUnauthorizedHandler, tokenStore } from '@/lib/api';
import type { Org, User } from '@/lib/types';

interface Session {
  user: User;
  org: Org;
}

interface AuthState {
  user: User | null;
  org: Org | null;
  loading: boolean;
  token: string | null;
  isExporter: boolean;
  isProvider: boolean;
  isAdmin: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (input: Record<string, unknown>) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [token, setToken] = useState<string | null>(tokenStore.get());
  const [loading, setLoading] = useState(!!tokenStore.get());

  const logout = useCallback(() => {
    tokenStore.clear();
    setToken(null);
    setSession(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!tokenStore.get()) return;
    try {
      setSession(await api<Session>('/auth/me'));
    } catch {
      logout();
    } finally {
      setLoading(false);
    }
  }, [logout]);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    void refresh();
  }, [logout, refresh]);

  const accept = (res: Session & { token: string }) => {
    tokenStore.set(res.token);
    setToken(res.token);
    setSession({ user: res.user, org: res.org });
  };

  const value = useMemo<AuthState>(
    () => ({
      user: session?.user ?? null,
      org: session?.org ?? null,
      token,
      loading,
      isExporter: session?.org.type === 'exporter',
      isProvider: session?.org.type === 'provider',
      isAdmin: session?.org.type === 'admin' || session?.user.role === 'admin',
      login: async (email, password) => accept(await api('/auth/login', { body: { email, password } })),
      register: async (input) => accept(await api('/auth/register', { body: input })),
      logout,
      refresh,
    }),
    [session, token, loading, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
