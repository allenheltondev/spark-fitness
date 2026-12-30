import type { ValidationIssue } from '@spark/domain';
import type { Permission } from './auth/principal';

/** Transport-neutral failures. The HTTP router and the MCP adapter each map `code` to their own shape. */
export abstract class ServiceError extends Error {
  abstract readonly code: string;
}

export type RejectionReason =
  | 'missing'
  | 'malformed'
  | 'invalid_signature'
  | 'expired'
  | 'wrong_issuer'
  | 'wrong_client'
  | 'wrong_token_use'
  | 'invalid_claims'
  | 'unknown_key'
  | 'wrong_secret';

/** `reason` is for logs and tests. Never tell the caller which check failed. */
export class UnauthenticatedError extends ServiceError {
  readonly code = 'unauthenticated';
  constructor(readonly reason: RejectionReason) {
    super('Sign in and try again');
  }
}

/** The signing keys or the MCP key store could not be read, so the credential was neither accepted nor rejected. */
export class AuthUnavailableError extends ServiceError {
  readonly code = 'auth_unavailable';
  constructor(options?: ErrorOptions) {
    super('Credentials cannot be checked right now', options);
  }
}

export class ForbiddenError extends ServiceError {
  readonly code = 'forbidden';
  constructor(readonly permission: Permission | 'athlete') {
    super(
      permission === 'athlete'
        ? 'Only the athlete can do this, from the Spark app'
        : `This request needs the ${permission} permission`,
    );
  }
}

export class NotFoundError extends ServiceError {
  readonly code = 'not_found';
  constructor(message = 'Not found') {
    super(message);
  }
}

export class RevisionConflictError extends ServiceError {
  readonly code = 'revision_conflict';
  /** `currentRevision` is 0 when no record exists. */
  constructor(readonly currentRevision: number) {
    super('The record changed since it was read');
  }
}

/** The caller's `expectedRevision` is out of date, as opposed to losing a race that a rerun can settle. */
export class StaleRevisionError extends RevisionConflictError {}

export class OperationConflictError extends ServiceError {
  readonly code = 'operation_conflict';
  constructor() {
    super('This operationId was already used for a different request');
  }
}

export class ValidationFailedError extends ServiceError {
  readonly code = 'validation_failed';
  constructor(readonly issues: ValidationIssue[]) {
    super('The request is not valid');
  }
}

/** Contention outlasted the retries. Nothing was written; retry with the same operationId. */
export class StoreBusyError extends ServiceError {
  readonly code = 'busy';
  constructor() {
    super('The record is busy; retry the same request');
  }
}

export function invalid(path: string, code: string, message: string, remediation: string): ValidationFailedError {
  return new ValidationFailedError([{ path, severity: 'error', code, message, remediation }]);
}
