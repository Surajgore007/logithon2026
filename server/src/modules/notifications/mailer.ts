import { config } from '../../config';
import { enqueue, registerJob } from '../../platform/queue';
import { send, type Channel } from '../../platform/channels';

/** All outgoing messages go through the job queue so a slow SMTP server never blocks a request. */
export async function queueMessage(channel: Channel, to: string, subject: string, body: string, userId?: string | null, idempotencyKey?: string) {
  await enqueue('message.send', { channel, to, subject, body, userId: userId ?? null }, { idempotencyKey, maxAttempts: 4 });
}

export const queueEmail = (to: string, subject: string, body: string, userId?: string | null, key?: string) =>
  queueMessage('email', to, subject, body, userId, key);

registerJob('message.send', async (p) => {
  await send(p.channel as Channel, { to: String(p.to), subject: String(p.subject ?? ''), body: String(p.body), userId: (p.userId as string) ?? null });
});

export const link = (path: string) => `${config.publicUrl}${path}`;

export const emails = {
  verify: (name: string, token: string) => ({
    subject: 'Confirm your email for Softlink',
    body: `Hi ${name},\n\nPlease confirm your email address:\n${link(`/verify-email?token=${token}`)}\n\nThe link expires in 48 hours.`,
  }),
  reset: (name: string, token: string) => ({
    subject: 'Reset your Softlink password',
    body: `Hi ${name},\n\nUse this link to set a new password (valid for 1 hour):\n${link(`/reset-password?token=${token}`)}\n\nIf you did not ask for this, ignore this email – your password is unchanged.`,
  }),
  invite: (org: string, inviter: string, token: string) => ({
    subject: `${inviter} invited you to ${org} on Softlink`,
    body: `${inviter} added you to ${org}'s Softlink workspace.\n\nAccept the invitation and choose a password:\n${link(`/accept-invite?token=${token}`)}\n\nThe link expires in 7 days.`,
  }),
  partnerInvite: (fromOrg: string, company: string, token: string, message?: string | null) => ({
    subject: `${fromOrg} wants to work with ${company} on Softlink`,
    body: `${fromOrg} uses Softlink to coordinate export shipments and would like ${company} to join.${message ? `\n\nTheir message: "${message}"` : ''}\n\nCreate your free provider account:\n${link(`/register?partnerInvite=${token}`)}`,
  }),
};
