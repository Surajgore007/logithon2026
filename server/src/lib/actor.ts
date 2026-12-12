import type { OrgType } from '../../../shared/constants';

/**
 * Everything that changes data does so on behalf of an Actor. The same service functions are
 * used by the web UI (JWT), the partner REST API (API key), CSV imports, guest links and the scheduler,
 * so authorisation and audit logic live in one place.
 */
export type ActorSource = 'ui' | 'api' | 'import' | 'guest' | 'system';

export interface Actor {
  userId: string | null;
  orgId: string;
  orgType: OrgType;
  orgName: string;
  /** Human readable label used in activity logs, e.g. "Priya (Shree Exports)" */
  label: string;
  source: ActorSource;
  isAdmin: boolean;
  /** API key scopes, only set when source === 'api' */
  scopes?: string[];
}

export const SYSTEM_ACTOR: Actor = {
  userId: null,
  orgId: 'system',
  orgType: 'admin',
  orgName: 'LogiConnect',
  label: 'LogiConnect',
  source: 'system',
  isAdmin: true,
};
