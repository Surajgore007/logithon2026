import { and, eq, isNull, gt } from 'drizzle-orm';
import { db } from '../../db/client';
import { authTokens, organizations, sessions, users } from '../../db/schema';
import { newId } from '../../lib/ids';
import { randomToken, sha256 } from '../../lib/crypto';

export type UserRow = typeof users.$inferSelect;
export type OrgRow = typeof organizations.$inferSelect;

export const findUserByEmail = async (email: string) =>
  (await db().select().from(users).where(eq(users.email, email.toLowerCase())))[0] ?? null;

export const findUser = async (id: string) => (await db().select().from(users).where(eq(users.id, id)))[0] ?? null;

export async function findUserWithOrg(id: string) {
  const rows = await db().select({ user: users, org: organizations }).from(users).innerJoin(organizations, eq(organizations.id, users.orgId)).where(eq(users.id, id));
  return rows[0] ?? null;
}

export async function createToken(kind: string, userId: string | null, ttlMinutes: number, data?: Record<string, unknown>) {
  const token = randomToken();
  await db().insert(authTokens).values({
    id: newId('tok'),
    userId,
    kind,
    tokenHash: sha256(token),
    data: data ?? null,
    expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
  });
  return token;
}

/** Atomically consumes a single-use token; returns null if unknown, used or expired. */
export async function consumeToken(kind: string, token: string) {
  const rows = await db()
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(authTokens.tokenHash, sha256(token)), eq(authTokens.kind, kind), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())))
    .returning();
  return rows[0] ?? null;
}

export async function peekToken(kind: string, token: string) {
  const rows = await db()
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, sha256(token)), eq(authTokens.kind, kind), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date())));
  return rows[0] ?? null;
}

export async function insertSession(userId: string, family: string, days: number, meta: { ua?: string; ip?: string }) {
  const token = randomToken(48);
  const id = newId('ses');
  const expiresAt = new Date(Date.now() + days * 86400_000);
  await db().insert(sessions).values({ id, userId, family, tokenHash: sha256(token), expiresAt, userAgent: meta.ua?.slice(0, 300) ?? null, ip: meta.ip ?? null });
  return { token, id, expiresAt };
}

export const findSession = async (token: string) => (await db().select().from(sessions).where(eq(sessions.tokenHash, sha256(token))))[0] ?? null;

export const revokeSession = (id: string) => db().update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
export const revokeFamily = (family: string) => db().update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.family, family), isNull(sessions.revokedAt)));
export const revokeAllForUser = (userId: string) => db().update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
