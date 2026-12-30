import type { fixtures } from '@spark/domain';
import { keys } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';

/** Loads a synthetic athlete's profile, phase, session and set revisions into an empty partition. */
export async function seedAthlete(
  store: TenantStore,
  { profile, phase, record }: Pick<fixtures.SyntheticAthlete, 'profile' | 'phase' | 'record'>,
): Promise<void> {
  await store.withIdempotency('seed', { action: 'seed', phase: phase.name }, (tx) => {
    tx.put({ key: keys.profile(), type: 'profile', data: profile }, 0);
    tx.append({ key: keys.phase(phase.id), type: 'phase', data: phase });
    tx.append({ key: keys.session(record.session.id), type: 'session', data: record.session });
    for (const result of record.results) {
      tx.append({
        key: keys.setResult(result.sessionId, result.id, result.revision),
        type: 'set',
        data: result,
        history: {
          exercise: result.exercise,
          at: result.completedAt ?? result.recordedAt,
          sessionId: result.sessionId,
          resultId: result.id,
          revision: result.revision,
        },
      });
    }
    return null;
  });
}
