import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { get, insert, newId, now, run, tx } from '../../db';
import { actorOf, requireAuth, signToken } from '../../lib/auth';
import { conflict, HttpError } from '../../lib/errors';
import { parse } from '../../lib/http';
import { orgWithProfile } from '../orgs/service';
import { CATEGORY_IDS } from '../../../../shared/constants';

export const authRouter = Router();

const registerSchema = z.object({
  orgType: z.enum(['exporter', 'provider']),
  orgName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  phone: z.string().trim().max(30).optional(),
  city: z.string().trim().max(60).optional(),
  state: z.string().trim().max(60).optional(),
  gstin: z.string().trim().max(20).optional(),
  iec: z.string().trim().max(20).optional(),
  categories: z.array(z.enum(CATEGORY_IDS as [string, ...string[]])).optional(),
});

function session(userId: string) {
  const user = get('SELECT id, name, email, role, phone, title, org_id FROM users WHERE id = ?', userId)!;
  return { token: signToken(userId), user, org: orgWithProfile(user.org_id) };
}

authRouter.post('/register', (req, res) => {
  const body = parse(registerSchema, req.body);
  if (get('SELECT 1 FROM users WHERE email = ?', body.email)) throw conflict('An account with this email already exists');
  if (body.orgType === 'provider' && !body.categories?.length) throw new HttpError(400, 'Select at least one service category');
  const orgId = newId('org');
  const userId = newId('usr');
  const ts = now();
  tx(() => {
    insert('organizations', {
      id: orgId,
      type: body.orgType,
      name: body.orgName,
      email: body.email,
      phone: body.phone,
      city: body.city,
      state: body.state,
      gstin: body.gstin,
      iec: body.iec,
      verification_status: 'unverified',
      created_at: ts,
    });
    if (body.orgType === 'provider') {
      insert('provider_profiles', { org_id: orgId, categories: body.categories ?? [], cargo_types: ['general'], modes: ['sea'] });
    }
    insert('users', {
      id: userId,
      org_id: orgId,
      name: body.name,
      email: body.email.toLowerCase(),
      password_hash: bcrypt.hashSync(body.password, 10),
      role: 'owner',
      phone: body.phone,
      created_at: ts,
      last_login_at: ts,
    });
  });
  res.status(201).json(session(userId));
});

authRouter.post('/login', (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().trim(), password: z.string() }), req.body);
  const user = get<{ id: string; password_hash: string }>('SELECT id, password_hash FROM users WHERE email = ?', email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) throw new HttpError(401, 'Invalid email or password');
  run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);
  res.json(session(user.id));
});

authRouter.get('/me', requireAuth, (req, res) => {
  const { token: _t, ...rest } = session(actorOf(req).userId!);
  res.json(rest);
});

authRouter.post('/change-password', requireAuth, (req, res) => {
  const a = actorOf(req);
  const body = parse(z.object({ current: z.string(), next: z.string().min(8) }), req.body);
  const u = get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', a.userId)!;
  if (!bcrypt.compareSync(body.current, u.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  run('UPDATE users SET password_hash = ? WHERE id = ?', bcrypt.hashSync(body.next, 10), a.userId);
  res.json({ ok: true });
});
