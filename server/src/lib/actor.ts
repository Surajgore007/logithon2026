import type { ApiScope, OrgKind, OrgRole } from '@softlink/shared';

/**
 * Who is performing an action. Every service function takes an Actor, so the same business
 * rules, permission checks and audit trail apply to the web app, the public API, CSV imports,
 * no-login links and background jobs.
 */
export interface Actor {
  kind: 'user' | 'api' | 'guest' | 'system';
  source: 'ui' | 'api' | 'import' | 'guest' | 'system';
  userId: string | null;
  userName: string;
  orgId: string | null;
  orgName: string;
  orgKind: OrgKind | null;
  orgRole: OrgRole | null;
  isPlatformAdmin: boolean;
  scopes?: ApiScope[];
  apiKeyId?: string;
  guest?: { linkId: string; kind: string; targetId: string; shipmentId: string; label: string | null };
  ip?: string;
}

export const SYSTEM: Actor = {
  kind: 'system', source: 'system', userId: null, userName: 'Softlink', orgId: null, orgName: 'Softlink',
  orgKind: null, orgRole: null, isPlatformAdmin: false,
};

export const actorLabel = (a: Actor) =>
  a.kind === 'system' ? 'Softlink' : a.kind === 'guest' ? `${a.guest?.label ?? 'Guest link'} (via ${a.orgName})` : a.kind === 'api' ? `${a.orgName} (API)` : `${a.userName} (${a.orgName})`;

export const asImport = (a: Actor): Actor => ({ ...a, source: 'import' });
