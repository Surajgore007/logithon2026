import crypto from 'node:crypto';
import { all, get, insert, newId, now, parseJson, run } from '../../db';
import { badRequest, notFound } from '../../lib/errors';
import { hashApiKey } from '../../lib/auth';
import type { Actor } from '../../lib/actor';
import { API_SCOPES } from '../../../../shared/constants';

export function listApiKeys(actor: Actor) {
  return all(
    'SELECT id, name, prefix, scopes, created_at, last_used_at, revoked_at FROM api_keys WHERE org_id = ? ORDER BY created_at DESC',
    actor.orgId,
  ).map((k) => ({ ...k, scopes: parseJson<string[]>(k.scopes, []) }));
}

/** Creates a key and returns the plaintext once. Only a SHA-256 hash is stored. */
export function createApiKey(actor: Actor, input: { name: string; scopes?: string[] }) {
  const scopes = input.scopes?.length ? input.scopes : [...API_SCOPES];
  const bad = scopes.filter((s) => !(API_SCOPES as readonly string[]).includes(s));
  if (bad.length) throw badRequest(`Unknown scopes: ${bad.join(', ')}`);
  const key = `lck_${crypto.randomBytes(24).toString('base64url')}`;
  const id = newId('key');
  insert('api_keys', {
    id,
    org_id: actor.orgId,
    name: input.name,
    prefix: key.slice(0, 12),
    key_hash: hashApiKey(key),
    scopes,
    created_by: actor.label,
    created_at: now(),
  });
  return { id, name: input.name, prefix: key.slice(0, 12), scopes, key };
}

export function revokeApiKey(actor: Actor, id: string) {
  const k = get('SELECT id FROM api_keys WHERE id = ? AND org_id = ?', id, actor.orgId);
  if (!k) throw notFound('API key');
  run('UPDATE api_keys SET revoked_at = ? WHERE id = ?', now(), id);
}
