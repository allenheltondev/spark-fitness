import type { Actor, Id } from '@spark/domain';
import { ForbiddenError } from '../errors';

/** Tokens carry them as the scopes `read`, `plan` and `sensitive` of a Cognito resource server. See `scopeOf`. */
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

/** The scope that grants a permission, as `<resource server identifier>/<name>`. */
export const scopeOf = (permission: Permission, resource = 'spark'): string => `${resource}/${permission.slice('spark/'.length)}`;

declare const verified: unique symbol;

export interface PrincipalFields {
  /** Cognito `sub`. The only value that ever selects a partition. */
  readonly subject: Id;
  readonly permissions: ReadonlySet<Permission>;
  readonly tokenUse: 'id' | 'access';
  readonly clientId: string;
}

/** A verified caller. The brand means only the authenticator can produce one. */
export type Principal = PrincipalFields & { readonly [verified]: true };

export function requirePermission(principal: Principal, permission: Permission): void {
  if (!principal.permissions.has(permission)) throw new ForbiddenError(permission);
}

/** Only Spark's own client sends ID tokens; the authenticator enforces it. */
export const actorOf = (principal: Principal): Actor => (principal.tokenUse === 'id' ? 'athlete' : 'coach');
