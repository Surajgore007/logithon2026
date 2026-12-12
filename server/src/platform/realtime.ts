import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { config } from '../config';
import { logger } from '../lib/logger';

/**
 * Realtime is invalidation-only: the server tells clients *what changed* ("shipment X tasks"),
 * clients refetch through the normal REST API, so permission checks are never bypassed.
 * Sockets join org and user rooms after authenticating with the access token.
 */
let io: Server | null = null;
type Verify = (token: string) => Promise<{ userId: string; orgId: string } | null>;

export function initRealtime(server: HttpServer, verify: Verify) {
  io = new Server(server, { cors: { origin: config.corsOrigins, credentials: true }, path: '/socket.io' });
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const who = typeof token === 'string' ? await verify(token).catch(() => null) : null;
    if (!who) return next(new Error('unauthorized'));
    socket.data.userId = who.userId;
    socket.data.orgId = who.orgId;
    next();
  });
  io.on('connection', (socket) => {
    void socket.join([`org:${socket.data.orgId}`, `user:${socket.data.userId}`]);
  });
  logger.info('realtime ready');
}

export function emitToOrgs(orgIds: Iterable<string>, event: string, payload: unknown) {
  if (!io) return;
  const rooms = [...new Set(orgIds)].map((id) => `org:${id}`);
  if (rooms.length) io.to(rooms).emit(event, payload);
}

export function emitToUsers(userIds: Iterable<string>, event: string, payload: unknown) {
  if (!io) return;
  const rooms = [...new Set(userIds)].map((id) => `user:${id}`);
  if (rooms.length) io.to(rooms).emit(event, payload);
}

export async function closeRealtime() {
  await io?.close();
  io = null;
}
