import { EXERCISE_CATALOG, getExercise } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MANIFEST } from './clips';
import { createClipSelector, defaultClip } from './selection';
import {
  createCelebrationLog,
  propForExercise,
  REST_DAY_SCENES,
  restDayClipId,
  restDayScene,
  restPreviewEnergy,
  sleepTapClipId,
} from './transitions';

describe('rest countdown preview', () => {
  const at = (remainingMs: number) =>
    restPreviewEnergy({ remainingMs, restingEnergy: 'chill', nextEnergy: 'ember' });

  it('previews the next energy only in the last 15 seconds', () => {
    expect(at(15_001)).toEqual({ energy: 'chill', previewing: false });
    expect(at(15_000)).toEqual({ energy: 'ember', previewing: true });
    expect(at(-2000)).toEqual({ energy: 'ember', previewing: true });
  });

  it('reverses when rest is extended and previews again as it runs out', () => {
    expect(at(9000).previewing).toBe(true);
    expect(at(9000 + 30_000)).toEqual({ energy: 'chill', previewing: false });
    expect(at(14_000).energy).toBe('ember');
  });

  it('stays resting when no set follows', () => {
    expect(restPreviewEnergy({ remainingMs: 0, restingEnergy: 'chill', nextEnergy: undefined })).toEqual({
      energy: 'chill',
      previewing: false,
    });
  });
});

function fakeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe('record celebration', () => {
  it('plays once per record id, also after a reload', () => {
    const storage = fakeStorage();
    const log = createCelebrationLog('athlete-a', storage);
    expect(log.claim('record-1')).toBe(true);
    expect(log.claim('record-1')).toBe(false);
    expect(log.claim('record-2')).toBe(true);
    expect(createCelebrationLog('athlete-a', storage).claim('record-1')).toBe(false);
  });

  it('keeps two athletes with the same record id apart', () => {
    const storage = fakeStorage();
    expect(createCelebrationLog('athlete-a', storage).claim('record-1')).toBe(true);
    expect(createCelebrationLog('athlete-b', storage).claim('record-1')).toBe(true);
  });

  it('survives broken storage', () => {
    const log = createCelebrationLog('athlete-a', {
      getItem: () => '{not json',
      setItem: () => {
        throw new Error('quota');
      },
    });
    expect(log.claim('record-1')).toBe(true);
    expect(log.claim('record-1')).toBe(false);
  });
});

describe('props', () => {
  it.each([
    ['bench.flat.barbell', 'barbell'],
    ['row.bent-over.dumbbell', 'dumbbell'],
    ['swing.two-hand.kettlebell', 'kettlebell'],
    ['pull-up.strict.bodyweight', 'none'],
    ['row.steady.rower', 'none'],
    ['slam.overhead.medicine-ball', 'none'],
    ['unknown.movement', 'none'],
  ])('%s uses %s', (id, prop) => {
    expect(propForExercise(id)).toBe(prop);
  });

  it('accepts an exercise, and has a determined clip for every prop in the catalog', () => {
    expect(propForExercise(getExercise('squat.back.barbell'))).toBe('barbell');
    for (const exercise of EXERCISE_CATALOG) {
      const prop = propForExercise(exercise);
      expect(defaultClip(DEFAULT_MANIFEST, 'determined', 'neutral', prop)?.prop ?? 'none').toBe(prop);
    }
  });

  it('never substitutes another prop or a mismatched face', () => {
    expect(defaultClip(DEFAULT_MANIFEST, 'ember', 'neutral', 'barbell')).toBeUndefined();
    expect(defaultClip(DEFAULT_MANIFEST, 'chill', 'sleepy')).toBeUndefined();
  });
});

describe('rest days', () => {
  it('is stable within a day and rotates through all three scenes', () => {
    expect(restDayScene('2030-03-10', 'a')).toBe(restDayScene('2030-03-10', 'a'));
    const week = ['2030-03-10', '2030-03-11', '2030-03-12'].map((date) => restDayScene(date, 'a'));
    expect([...week].sort()).toEqual([...REST_DAY_SCENES].sort());
    expect(restDayScene('1999-12-31', 'a')).toBeDefined();
    const starts = new Set(Array.from({ length: 20 }, (_, i) => restDayScene('2030-03-10', i)));
    expect(starts.size).toBe(3);
  });

  it('offers a side-eye only for sleeping scenes, and every id exists', () => {
    const ids = DEFAULT_MANIFEST.clips.map((clip) => clip.id);
    for (const scene of REST_DAY_SCENES) {
      expect(ids).toContain(restDayClipId(scene));
      const reaction = sleepTapClipId(restDayClipId(scene));
      expect(reaction === undefined).toBe(scene === 'coffee');
      if (reaction) expect(ids).toContain(reaction);
    }
  });
});

describe('rare reactions', () => {
  const rare = (id: string | undefined) => Boolean(id?.startsWith('rare-'));
  const run = (seed: string) => {
    const selector = createClipSelector(DEFAULT_MANIFEST, seed);
    return Array.from({ length: 600 }, (_, i) => selector.next('chill', i * 4000)?.id);
  };

  it('is reproducible for a seed and uncommon', () => {
    expect(run('spark')).toEqual(run('spark'));
    expect(run('spark')).not.toEqual(run('other'));
    const count = run('spark').filter(rare).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(60);
  });

  it('waits out the cooldown before repeating', () => {
    const times = run('spark').flatMap((id, i) => (rare(id) ? [i * 4000] : []));
    expect(times.length).toBeGreaterThan(1);
    times.slice(1).forEach((time, i) => expect(time - times[i]!).toBeGreaterThanOrEqual(90_000));
  });

  it('keeps moments and props out of ambient selection', () => {
    const selector = createClipSelector(DEFAULT_MANIFEST, 'x');
    for (let i = 0; i < 300; i++) {
      const clip = selector.next('determined', i * 1000)!;
      expect(clip.moment).toBeUndefined();
      expect(clip.prop).toBeUndefined();
    }
  });
});
