import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  acceptInviteSchema, forgotSchema, loginSchema, mfaCodeSchema, mfaVerifySchema, passwordSchema, registerSchema, resetSchema, tokenSchema,
} from '@softlink/shared';
import { config } from '../../config';
import { AppError } from '../../lib/errors';
import { actor, parse } from '../../lib/http';
import * as auth from './service';
import { requireAuth } from './middleware';

const COOKIE = 'sl_refresh';
const cookieOpts = () => ({
  httpOnly: true,
  secure: config.isProd,
  sameSite: 'strict' as const,
  path: '/api/auth',
  maxAge: config.refreshTokenDays * 86400_000,
});
const meta = (req: Request) => ({ ua: req.header('user-agent'), ip: req.ip });

function setSession(res: Response, s: auth.IssuedSession & { user: unknown }) {
  res.cookie(COOKIE, s.refreshToken, cookieOpts());
  return { accessToken: s.accessToken, user: s.user };
}

/** Cookie-authenticated endpoints also need this header; browsers cannot add it cross-site without CORS approval. */
function requireCsrfHeader(req: Request) {
  if (req.header('x-requested-with') !== 'softlink') throw new AppError(403, 'csrf', 'Missing request header');
}

const limiter = (max: number, windowMinutes = 15) =>
  rateLimit({
    windowMs: windowMinutes * 60_000,
    limit: config.isTest ? 10_000 : max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many attempts. Please wait a few minutes and try again.' } }),
  });

export const authRouter = Router();

authRouter.post('/register', limiter(10, 60), async (req, res) => {
  const input = parse(registerSchema, req.body);
  const partnerInvite = typeof req.body?.partnerInviteToken === 'string' ? req.body.partnerInviteToken : undefined;
  const s = await auth.register(input, meta(req), { partnerInviteToken: partnerInvite });
  res.status(201).json(setSession(res, s));
});

authRouter.post('/login', limiter(20), async (req, res) => {
  const { email, password } = parse(loginSchema, req.body);
  const r = await auth.login(email, password, meta(req));
  if (r.mfaRequired) return res.json({ mfaRequired: true, mfaToken: r.mfaToken });
  res.json(setSession(res, r));
});

authRouter.post('/mfa/verify', limiter(20), async (req, res) => {
  const { mfaToken, code } = parse(mfaVerifySchema, req.body);
  const r = await auth.verifyMfaLogin(mfaToken, code, meta(req));
  if (r.mfaRequired) throw new AppError(500, 'unexpected', 'Unexpected MFA state');
  res.json(setSession(res, r));
});

authRouter.post('/refresh', limiter(120), async (req, res) => {
  requireCsrfHeader(req);
  const token = req.cookies?.[COOKIE];
  if (!token) return res.status(401).json({ error: { code: 'unauthorized', message: 'Please sign in' } });
  try {
    const s = await auth.refresh(token, meta(req));
    res.json(setSession(res, s));
  } catch (err) {
    res.clearCookie(COOKIE, { path: '/api/auth' });
    throw err;
  }
});

authRouter.post('/logout', async (req, res) => {
  requireCsrfHeader(req);
  await auth.logout(req.cookies?.[COOKIE]);
  res.clearCookie(COOKIE, { path: '/api/auth' });
  res.json({ ok: true });
});

authRouter.post('/verify-email', limiter(30), async (req, res) => {
  await auth.verifyEmail(parse(tokenSchema, req.body).token);
  res.json({ ok: true });
});
authRouter.post('/forgot-password', limiter(5), async (req, res) => {
  await auth.forgotPassword(parse(forgotSchema, req.body).email);
  res.json({ ok: true, message: 'If an account exists for that email, a reset link is on its way.' });
});
authRouter.post('/reset-password', limiter(10), async (req, res) => {
  const { token, password } = parse(resetSchema, req.body);
  await auth.resetPassword(token, password);
  res.json({ ok: true });
});
authRouter.get('/invite/:token', limiter(30), async (req, res) => res.json(await auth.inviteDetails(String(req.params.token))));
authRouter.post('/accept-invite', limiter(10), async (req, res) => {
  const { token, name, password } = parse(acceptInviteSchema, req.body);
  const r = await auth.acceptInvite(token, name, password, meta(req));
  if (r.mfaRequired) throw new AppError(500, 'unexpected', 'Unexpected MFA state');
  res.json(setSession(res, r));
});

// signed-in
authRouter.get('/me', requireAuth, async (req, res) => res.json(await auth.me(actor(req))));
authRouter.post('/resend-verification', requireAuth, limiter(5), async (req, res) => {
  await auth.resendVerification(actor(req));
  res.json({ ok: true });
});
authRouter.post('/change-password', requireAuth, limiter(10), async (req, res) => {
  const body = parse(z.object({ current: z.string().min(1), next: passwordSchema }), req.body);
  await auth.changePassword(actor(req), body.current, body.next);
  res.clearCookie(COOKIE, { path: '/api/auth' });
  res.json({ ok: true, message: 'Password changed. Please sign in again on your other devices.' });
});
authRouter.post('/mfa/setup', requireAuth, async (req, res) => res.json(await auth.mfaSetup(actor(req))));
authRouter.post('/mfa/enable', requireAuth, limiter(10), async (req, res) => {
  await auth.mfaEnable(actor(req), parse(mfaCodeSchema, req.body).code);
  res.json({ ok: true });
});
authRouter.post('/mfa/disable', requireAuth, limiter(10), async (req, res) => {
  await auth.mfaDisable(actor(req), parse(mfaCodeSchema, req.body).code);
  res.json({ ok: true });
});
