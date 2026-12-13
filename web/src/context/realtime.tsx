import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { useAuth } from '@/context/auth';
import { tokenStore } from '@/lib/api';

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!me || (!import.meta.env.DEV && import.meta.env.VITE_REALTIME_ENABLED !== 'true')) return;
    const socket = io({
      autoConnect: false,
      path: '/socket.io',
      auth: (callback) => callback({ token: tokenStore.get() }),
    });
    socket.on('changed', (event: { shipmentId?: string | null }) => {
      void queryClient.invalidateQueries({ queryKey: ['messages'] });
      if (event.shipmentId) void queryClient.invalidateQueries({ queryKey: ['conversations', event.shipmentId] });
    });
    socket.connect();
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [me?.id, queryClient]);

  return children;
}
