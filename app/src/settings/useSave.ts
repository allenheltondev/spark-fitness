import type { Id, ValidationIssue } from '@spark/domain';
import { useRef, useState } from 'react';
import { ApiError, newOperationId } from '../api';

export type SaveState =
  | { status: 'idle' | 'saving' | 'conflict' }
  | { status: 'saved'; message: string }
  | { status: 'invalid'; issues: ValidationIssue[] }
  | { status: 'failed'; message: string };

/**
 * One form's writes. A retry of the same content reuses its operation ID, because a lost answer may
 * mean the write already happened.
 */
export function useSave() {
  const [state, setState] = useState<SaveState>({ status: 'idle' });
  const pending = useRef<{ signature: string; operationId: Id }>(undefined);

  async function run(request: unknown, send: (operationId: Id) => Promise<unknown>, message = 'Saved'): Promise<boolean> {
    const signature = JSON.stringify(request);
    if (pending.current?.signature !== signature) pending.current = { signature, operationId: newOperationId() };
    setState({ status: 'saving' });
    try {
      await send(pending.current.operationId);
      pending.current = undefined;
      setState({ status: 'saved', message });
      return true;
    } catch (error) {
      setState(toState(error));
      return false;
    }
  }

  return {
    state,
    run,
    invalid: (issues: ValidationIssue[]) => setState({ status: 'invalid', issues }),
    reset: () => setState({ status: 'idle' }),
  };
}

function toState(error: unknown): SaveState {
  const failure = error instanceof ApiError ? error.failure : undefined;
  if (failure?.kind === 'revision-conflict') return { status: 'conflict' };
  if (failure?.kind === 'invalid') return { status: 'invalid', issues: failure.issues };
  if (failure?.kind === 'network') {
    return { status: 'failed', message: 'Could not reach Spark. Your entry is still here; try saving again.' };
  }
  return { status: 'failed', message: error instanceof ApiError ? error.message : 'Could not save. Try again.' };
}
