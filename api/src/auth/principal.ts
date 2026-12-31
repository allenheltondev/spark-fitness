import type { Actor, Id } from '@spark/domain';
import { ForbiddenError } from '../errors';

/** MCP keys hold them as the scopes `read`, `plan` and `sensitive`. Spark's own client holds them all. */
export const PERMISSIONS = {
  /** Plans, sessions and history. */
  read: 'spark/read',
  /** Change the profile, phases, schedule and logs. */
  plan: 'spark/plan',
  /** Raw records: measurements, readiness, mood, notes and full exports. */
  sensitive: 'spark/sensitive',
} as const;
export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSIONS);

declare const verified: unique symbol;

export interface PrincipalFields {
  /** Cognito `sub`. The only value that ever selects a partition. */
  readonly subject: Id;
  readonly permissions: ReadonlySet<Permission>;
  readonly tokenUse: 'id' | 'access' | 'key';
  /** The app client, or the ID of an MCP key. */
  readonly clientId: string;
}

/** A verified caller. The brand means only the authenticators can produce one. */
export type Principal = PrincipalFields & { readonly [verified]: true };

export function requirePermission(principal: Principal, permission: Permission): void {
  if (!principal.permissions.has(permission)) throw new ForbiddenError(permission);
}

/** Only Spark's own client sends ID tokens; the authenticator enforces it. */
export const actorOf = (principal: Principal): Actor => (principal.tokenUse === 'id' ? 'athlete' : 'coach');
