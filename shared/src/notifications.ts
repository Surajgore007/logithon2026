/** Notification categories a user can tune per channel (in-app, email, SMS, WhatsApp). */
export const NOTIFICATION_TYPES = [
  { id: 'task', label: 'Tasks assigned to me', defaults: { inApp: true, email: true, sms: false, whatsapp: false } },
  { id: 'rfq', label: 'Requests and quotes', defaults: { inApp: true, email: true, sms: false, whatsapp: false } },
  { id: 'milestone', label: 'Milestone updates', defaults: { inApp: true, email: false, sms: false, whatsapp: false } },
  { id: 'document', label: 'Documents shared or reviewed', defaults: { inApp: true, email: false, sms: false, whatsapp: false } },
  { id: 'message', label: 'Messages and queries', defaults: { inApp: true, email: true, sms: false, whatsapp: false } },
  { id: 'exception', label: 'Exceptions and delays', defaults: { inApp: true, email: true, sms: true, whatsapp: true } },
  { id: 'cutoff', label: 'Cutoff warnings', defaults: { inApp: true, email: true, sms: true, whatsapp: true } },
  { id: 'partner', label: 'Partner invitations', defaults: { inApp: true, email: true, sms: false, whatsapp: false } },
  { id: 'account', label: 'Account and security', defaults: { inApp: true, email: true, sms: false, whatsapp: false } },
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]['id'];
export type ChannelPrefs = { inApp: boolean; email: boolean; sms: boolean; whatsapp: boolean };
export const defaultPrefs = (): Record<NotificationType, ChannelPrefs> =>
  Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t.id, { ...t.defaults }])) as Record<NotificationType, ChannelPrefs>;
