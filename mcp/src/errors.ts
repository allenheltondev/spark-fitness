import { AnalyticsQueryError } from '@spark/analytics';
import { ForbiddenError, invalid, RevisionConflictError, ServiceError, StoreBusyError, ValidationFailedError } from '@spark/api';
import type { ValidationIssue } from '@spark/domain';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { argumentPaths, issueLines, lines } from './tools/tool';

/** What a tool answers when it fails. The assistant can read it and correct itself, unlike a protocol error. */
export interface ToolFailure {
  code: string;
  message: string;
  remediation?: string;
  /** With `revision_conflict`. 0 when the record does not exist. */
  currentRevision?: number;
  /** With `validation_failed`. */
  issues?: ValidationIssue[];
}

/** Undefined for a failure that is ours. The caller logs it and tells the client nothing. */
export function toFailure(error: unknown): ToolFailure | undefined {
  if (error instanceof AnalyticsQueryError) {
    return toFailure(invalid(error.field, 'invalid_argument', error.message, 'Correct the argument'));
  }
  if (!(error instanceof ServiceError)) return undefined;
  const { code, message } = error;
  if (error instanceof ValidationFailedError) {
    return { code, message: 'Nothing was changed. Correct these issues', issues: argumentPaths(error.issues) };
  }
  if (error instanceof RevisionConflictError) {
    return {
      code,
      message: `Nothing was changed. The record changed since you read it and is at revision ${error.currentRevision}`,
      currentRevision: error.currentRevision,
      remediation: 'Reread it, reconcile your change with what is there now, then send it with the new revision and a new operationId',
    };
  }
  if (error instanceof StoreBusyError) {
    return { code, message, remediation: 'Send the identical request again, with the same operationId' };
  }
  if (error instanceof ForbiddenError) {
    return { code, message, remediation: 'The athlete can grant this when connecting the assistant. Do not retry without it' };
  }
  return { code, message };
}

export const failureResult = (failure: ToolFailure): CallToolResult => ({
  isError: true,
  structuredContent: { error: failure },
  content: [
    {
      type: 'text',
      text: lines(`${failure.code}: ${failure.message}.`, failure.remediation && `${failure.remediation}.`, failure.issues && issueLines(failure.issues)),
    },
  ],
});
