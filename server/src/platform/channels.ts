import { config } from '../config';
import { db } from '../db/client';
import { outbox } from '../db/schema';
import { newId } from '../lib/ids';
import { logger } from '../lib/logger';
import { AppError } from '../lib/errors';

/**
 * Outgoing email, SMS and WhatsApp. Each channel has a real adapter that is used only when its
 * credentials are configured. Without credentials the message is written to the *dev outbox*
 * (visible in the app under Dev outbox) – nothing is silently dropped or pretended sent.
 */
export type Channel = 'email' | 'sms' | 'whatsapp';
export interface OutMessage {
  to: string;
  subject?: string;
  body: string;
  userId?: string | null;
}

export const channelModes = () => ({
  email: config.smtpUrl ? 'smtp' : 'dev_outbox',
  sms: config.sms.url && config.sms.key ? 'http_gateway' : 'dev_outbox',
  whatsapp: config.whatsapp.token && config.whatsapp.phoneNumberId ? 'whatsapp_cloud_api' : 'dev_outbox',
});

let transport: { sendMail: (m: Record<string, unknown>) => Promise<unknown> } | null = null;
async function smtp() {
  if (!transport) {
    const nodemailer = await import('nodemailer');
    transport = nodemailer.createTransport(config.smtpUrl);
  }
  return transport;
}

async function deliver(channel: Channel, m: OutMessage): Promise<{ status: string; provider: string; error?: string }> {
  const mode = channelModes()[channel];
  if (mode === 'dev_outbox') return { status: 'dev_outbox', provider: 'dev_outbox' };
  try {
    if (channel === 'email') {
      const to = config.mailOverrideTo || m.to;
      const subject = config.mailOverrideTo && m.to !== config.mailOverrideTo ? `[To: ${m.to}] ${m.subject ?? ''}` : m.subject;
      const text = config.mailOverrideTo && m.to !== config.mailOverrideTo ? `[Redirected from ${m.to}]\n\n${m.body}` : m.body;
      await (await smtp()).sendMail({ from: config.mailFrom, to, subject, text });
    } else if (channel === 'whatsapp') {
      const r = await fetch(`https://graph.facebook.com/v21.0/${config.whatsapp.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.whatsapp.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: m.to.replace(/\D/g, ''), type: 'text', text: { body: m.body.slice(0, 4000) } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new Error(`WhatsApp API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    } else {
      const r = await fetch(config.sms.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.sms.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: m.to, sender: config.sms.sender, message: m.body.slice(0, 480) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new Error(`SMS gateway ${r.status}`);
    }
    return { status: 'sent', provider: mode };
  } catch (err) {
    return { status: 'failed', provider: mode, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * While suppressed (only the demo seed does this) nothing is delivered and no outbox row is written:
 * seeding must never send an email, OTP or notification. Real requests never set this.
 */
let suppressed = 0;
export const outboundSuppressed = () => suppressed > 0;
export async function withOutboundSuppressed<T>(fn: () => Promise<T>): Promise<T> {
  suppressed++;
  try {
    return await fn();
  } finally {
    suppressed--;
  }
}

export async function send(channel: Channel, m: OutMessage) {
  if (suppressed > 0) return;
  const result = await deliver(channel, m);
  await db().insert(outbox).values({
    id: newId('out'),
    channel,
    to: m.to,
    subject: m.subject ?? null,
    body: m.body,
    status: result.status,
    provider: result.provider,
    error: result.error ?? null,
    userId: m.userId ?? null,
  });
  if (result.status === 'failed') {
    logger.warn({ channel, to: m.to, err: result.error }, 'message delivery failed');
    // Provider details (which may name the account owner) stay in the log and outbox, not in the response.
    throw new AppError(502, 'delivery_failed', `The ${channel === 'email' ? 'email' : channel} could not be sent – the provider refused it. Please try again later or contact the exporter.`);
  }
  return result;
}
