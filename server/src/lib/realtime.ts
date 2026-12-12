import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { verifyToken, actorForUser } from './auth';
import { config } from '../config';

let io: Server | null = null;

/**
 * Socket.IO rooms:
 *   user:<id>  - personal notifications
 *   org:<id>   - everything relevant to an organisation (shipment changes, messages)
 * Clients receive lightweight "something changed" events and refetch via REST, which keeps
 * authorisation in one place (the REST layer).
 */
export function initRealtime(server: HttpServer) {
  io = new Server(server, {
    cors: { origin: config.isProd ? config.publicUrl : true, credentials: true },
  });
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    const userId = token ? verifyToken(token) : null;
    const actor = userId ? actorForUser(userId) : null;
    if (!actor) return next(new Error('unauthorized'));
    socket.data.actor = actor;
    next();
  });
  io.on('connection', (socket) => {
    const actor = socket.data.actor;
    socket.join(`user:${actor.userId}`);
    socket.join(`org:${actor.orgId}`);
  });
  return io;
}

export function emitToOrgs(orgIds: Iterable<string>, event: string, payload: unknown) {
  if (!io) return;
  const rooms = [...new Set(orgIds)].map((id) => `org:${id}`);
  if (rooms.length) io.to(rooms).emit(event, payload);
}

export function emitToUser(userId: string, event: string, payload: unknown) {
  io?.to(`user:${userId}`).emit(event, payload);
}
