/**
 * Outbound notification channels (email, WhatsApp, SMS ...).
 *
 * In-app notifications are always stored and pushed over websockets. Additional channels are
 * pluggable: implement NotificationChannel and register it below. The default console channel
 * only logs high-severity alerts so the demo stays quiet. Replace it with an SMTP / WhatsApp
 * Business API adapter in production.
 */
export interface OutboundMessage {
  to: { userId: string; name: string; email: string; phone?: string | null };
  severity: 'info' | 'success' | 'warning' | 'critical';
  title: string;
  body?: string | null;
  link?: string | null;
}

export interface NotificationChannel {
  name: string;
  /** Return true if this channel should deliver the message. */
  accepts(msg: OutboundMessage): boolean;
  send(msg: OutboundMessage): Promise<void>;
}

const consoleChannel: NotificationChannel = {
  name: 'console',
  accepts: (m) => m.severity === 'critical',
  async send(m) {
    console.log(`[notify:${m.severity}] -> ${m.to.email}: ${m.title}${m.body ? ` - ${m.body}` : ''}`);
  },
};

const channels: NotificationChannel[] = [consoleChannel];

export function registerChannel(channel: NotificationChannel) {
  channels.push(channel);
}

export function dispatchOutbound(msg: OutboundMessage) {
  for (const ch of channels) {
    if (!ch.accepts(msg)) continue;
    ch.send(msg).catch((err) => console.error(`[channel:${ch.name}] failed`, err));
  }
}
