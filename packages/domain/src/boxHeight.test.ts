import { expect, it } from 'vitest';
import { applyActual, correctResult, resultFromTarget, type SetTarget } from './index';

const at = '2026-03-02T17:00:00.000Z';
const target: SetTarget = { id: 't', exercise: 'jump.box.bodyweight', reps: 3, restSeconds: 60, energy: 'excited', boxHeight: { value: 24, unit: 'in' } };
const apply = (input: Partial<Parameters<typeof applyActual>[0]> = {}) => applyActual({ target, sessionId: 's', completedAt: at, recordedAt: at, ...input });

it('records the prescribed box, a lower one, an unknown one, and none for other work', () => {
  const nailed = resultFromTarget(target, { sessionId: 's', recordedAt: at });
  expect(nailed.boxHeight).toEqual({ value: 24, unit: 'in' });
  const lower = apply({ previous: nailed, actual: { boxHeight: { value: 20, unit: 'in' } } });
  expect(lower).toMatchObject({ revision: 2, reps: 3, boxHeight: { value: 20 } });
  // A later correction of something else keeps it.
  expect(apply({ previous: lower, actual: { effort: 'solid' } }).boxHeight).toEqual({ value: 20, unit: 'in' });
  expect(apply({ actual: { boxHeight: null } })).not.toHaveProperty('boxHeight');
  expect(apply({ actual: { exercise: 'push-up.standard.bodyweight' } })).not.toHaveProperty('boxHeight');
  expect(correctResult(lower, { status: 'skipped' }, at)).not.toHaveProperty('boxHeight');
});
