import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuth } from './auth';
import { api } from '@/lib/api';
import type { Notification } from '@/lib/types';

export interface ChangedEvent {
  type: string;
  shipmentId: string | null;
  requestId: string | null;
  at: string;
}

type Handler = (payload: any) => void;

interface Toast {
  id: string;
  title: string;
  body?: string | null;
  severity: Notification['severity'];
  link?: string | null;
}

interface RealtimeState {
  connected: boolean;
  unreadNotifications: number;
  refreshUnread: () => void;
  subscribe: (event: string, handler: Handler) => () => void;
  toasts: Toast[];
  pushToast: (t: Omit<Toast, 'id'>) => void;
  dismissToast: (id: string) => void;
}

const RealtimeContext = createContext<RealtimeState | null>(null);

/**
 * One socket per session. The server pushes lightweight events:
 *  - "changed"      {type, shipmentId, requestId}  → screens refetch what they show
 *  - "notification" {title, body, severity, link}  → toast + unread badge
 *  - "message"      {conversationId, message}      → chat panels append
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  const socketRef = useRef<Socket | null>(null);
  const handlers = useRef(new Map<string, Set<Handler>>());
  const [connected, setConnected] = useState(false);
  const [unread, setUnread] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismissToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const pushToast = useCallback(
    (t: Omit<Toast, 'id'>) => {
      const id = Math.random().toString(36).slice(2);
      setToasts((list) => [...list.slice(-3), { ...t, id }]);
      setTimeout(() => dismissToast(id), t.severity === 'critical' ? 9000 : 5000);
    },
    [dismissToast],
  );

  const refreshUnread = useCallback(() => {
    if (!token) return;
    api<{ unread: number }>('/notifications?limit=1')
      .then((r) => setUnread(r.unread))
      .catch(() => undefined);
  }, [token]);

  useEffect(() => {
    if (!token) return;
    refreshUnread();
    const socket = io({ auth: { token }, transports: ['websocket', 'polling'] });
    socketRef.current = socket;
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.onAny((event: string, payload: unknown) => {
      handlers.current.get(event)?.forEach((h) => h(payload));
    });
    socket.on('notification', (n: Notification) => {
      setUnread((u) => u + 1);
      pushToast({ title: n.title, body: n.body, severity: n.severity, link: n.link });
    });
    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [token, refreshUnread, pushToast]);

  const subscribe = useCallback((event: string, handler: Handler) => {
    if (!handlers.current.has(event)) handlers.current.set(event, new Set());
    handlers.current.get(event)!.add(handler);
    return () => {
      handlers.current.get(event)?.delete(handler);
    };
  }, []);

  return (
    <RealtimeContext.Provider
      value={{ connected, unreadNotifications: unread, refreshUnread, subscribe, toasts, pushToast, dismissToast }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime() {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime must be used inside RealtimeProvider');
  return ctx;
}

/** Subscribe to a socket event for the lifetime of the component. */
export function useSocketEvent(event: string, handler: Handler) {
  const { subscribe } = useRealtime();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe(event, (p) => ref.current(p)), [event, subscribe]);
}
