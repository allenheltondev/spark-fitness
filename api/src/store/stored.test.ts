import { fixtures, PhaseDraftSchema, PhaseSchema } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLocalIssuer } from '../auth/localIssuer';
import { DayRecordSchema, toDays } from '../services/planState';
import { keys } from './keys';
import { createMemoryTable } from './memoryTable';
import { parseStored } from './stored';
import { createTenantStore } from './tenantStore';

const { ATHLETE_AURORA: A } = fixtures;
const day = { ...toDays(A.phase)[0]!, revision: 1 };

describe('stored records', () => {
  it('stay readable after a rollback to code without a field', async () => {
    const issuer = createLocalIssuer();
    const principal = await issuer.authenticator()({ headers: { authorization: `Bearer ${issuer.mintAppToken({ subject: A.subject })}` } });
    const store = createTenantStore(createMemoryTable(), principal);
    const key = keys.day(day.date, day.phaseId, day.occurrence.id);
    await store.putItem({ key, type: 'day', data: { ...day, trained: day.workout } }, 0);
    const before = DayRecordSchema.omit({ trained: true });
    expect(before.safeParse({ ...day, trained: day.workout }).success).toBe(false);
    expect((await store.getItem(key, before))?.data).toEqual(day);
    expect((await store.getItem(key, DayRecordSchema))?.data.trained).toEqual(day.workout);
  });

  it('lose unknown fields at any depth, without changing what was read', () => {
    const [block, ...blocks] = A.phase.workouts[0]!.blocks;
    const [first, ...workouts] = A.phase.workouts;
    const newer = { ...A.phase, later: { a: 1 }, workouts: [{ ...first, blocks: [{ ...block, later: 2, also: 3 }, ...blocks] }, ...workouts] };
    const copy = structuredClone(newer);
    expect(parseStored(PhaseSchema, newer)).toEqual(A.phase);
    expect(newer).toEqual(copy);
  });

  it('are still refused when a known field is wrong', () => {
    expect(() => parseStored(PhaseSchema, { ...A.phase, later: 1, name: 7 })).toThrow(z.ZodError);
    expect(() => parseStored(PhaseSchema, { later: 1 })).toThrow(z.ZodError);
  });

  it('are the only thing read this way: a request with an unknown field is refused', () => {
    const { revision: _, ...draft } = A.phase;
    expect(PhaseDraftSchema.safeParse({ ...draft, later: 1 }).success).toBe(false);
  });
});
