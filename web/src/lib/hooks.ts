import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { PlatformStatus } from './types';

/** Shared polling interval for live-ish updates between exporter and broker (no websockets needed). */
export const LIVE_MS = 15_000;

export const usePlatformStatus = () => useQuery({ queryKey: ['platform-status'], queryFn: () => api<PlatformStatus>('/platform/status', { anonymous: true }), staleTime: 60_000 });
