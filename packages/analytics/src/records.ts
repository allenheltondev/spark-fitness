import { boxHeightCm, comparabilityKey, formatBoxHeight, formatLoad, isSameBox } from '@spark/domain';
import type { Exercise, ExerciseId, Id, LocalDate } from '@spark/domain';
import type { AnalyticsSource, Dataset, Observation } from './dataset';
import { prepare } from './dataset';
import { available } from './envelope';
import type { AvailableMetric, SourceRef } from './envelope';
import { paginate } from './paginate';
import type { Page, PageQuery } from './paginate';
import { compareLoads, formatReps, loadKey, toPerformance } from './performance';
import type { Performance } from './performance';
import { pickBest, recordRule, scopeLimitations, select } from './select';
import { basisOf, loadDisplay } from './series';
import { rankEstimates } from './strength';

export type RecordCategory =
  /** Heaviest load for any completed rep count. */
  | 'heaviest-load'
  /** Heaviest load at one exact rep count. */
  | 'load-at-reps'
  /** Most reps at one exact load. Bodyweight movements only. */
  | 'reps-at-load'
  /** Highest Epley estimate. Never a lifted record. */
  | 'estimated-max';

export interface AthleteRecord {
  /** Stable while the record's holder changes. */
  id: string;
  /** `lifted` was performed. `estimated` was calculated. Label them differently. */
  kind: 'lifted' | 'estimated';
  category: RecordCategory;
  exercise: { id: ExerciseId; name: string; comparabilityKey: string };
  /** Such as `5 reps`, `Bodyweight` or `5 reps, 20 in box`, or null when the category says it all. */
  qualifier: string | null;
  localDate: LocalDate;
  /** The set that holds the record. */
  performance: Performance;
  metric: AvailableMetric<number>;
  /** What this beat. Null for a first result, which is a baseline rather than an improvement. */
  previous: { performance: Performance; source: SourceRef } | null;
}

/** All current records, by exercise. Recomputed from effective results, so a correction can revoke one. */
export function computeRecords(source: AnalyticsSource, query: { exercise?: ExerciseId | undefined } = {}): AthleteRecord[] {
  const dataset = prepare(source);
  const performed = new Map<ExerciseId, Exercise>();
  for (const { exercise, performed: done } of dataset.sessions.flatMap((s) => s.observations)) {
    if (exercise && done && (query.exercise === undefined || exercise.id === query.exercise)) {
      performed.set(exercise.id, exercise);
    }
  }
  return [...performed.values()]
    .flatMap((exercise) => exerciseRecords(dataset, exercise))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

function exerciseRecords(dataset: Dataset, exercise: Exercise): AthleteRecord[] {
  const { qualifying } = select(dataset, exercise, recordRule);
  const identity = { id: exercise.id, name: exercise.name, comparabilityKey: comparabilityKey(exercise) };
  const heavier = (a: Observation, b: Observation) => compareLoads(a.load, b.load);

  const lifted = (
    category: Exclude<RecordCategory, 'estimated-max'>,
    idSuffix: string,
    qualifier: string | null,
    compare: (a: Observation, b: Observation) => number,
    relevant: (observation: Observation) => boolean = () => true,
  ): AthleteRecord[] => {
    const selection = select(dataset, exercise, recordRule, relevant);
    const top = pickBest(selection.qualifying, compare);
    if (!top?.best.load) return [];
    const { best, previous } = top;
    const countsReps = category === 'reps-at-load';
    const reps = best.result.reps ?? 0;
    const metric = available(
      {
        method: 'lifted-record',
        unit: countsReps ? 'reps' : dataset.unit,
        basis: countsReps ? null : basisOf(exercise),
        asOf: dataset.asOf,
        sampleSize: selection.qualifying.length,
        sourceIds: [best.source],
        exclusions: selection.exclusions,
        limitations: scopeLimitations(dataset, exercise),
      },
      countsReps ? reps : top.best.load.value,
      countsReps ? { value: reps, text: formatReps(reps) } : loadDisplay(top.best.load),
    );
    return [
      {
        id: `${exercise.id}|${idSuffix}`,
        kind: 'lifted',
        category,
        exercise: identity,
        qualifier,
        localDate: best.source.localDate,
        performance: toPerformance(dataset, best),
        metric,
        previous: previous && { performance: toPerformance(dataset, previous), source: previous.source },
      },
    ];
  };

  const boxes = new Map(qualifying.map(({ result: { boxHeight } }) => [boxHeight && boxHeightCm(boxHeight).toFixed(1).padStart(5, '0'), boxHeight]));
  /** Each box height has its own records. A movement without a box has one group. */
  const onEachBox = [...boxes].flatMap(([boxKey, box]) => {
    const here = ({ result }: Observation) => isSameBox(result.boxHeight, box);
    const own = qualifying.filter(here);
    const id = (suffix: string) => (boxKey === undefined ? suffix : `${suffix}|box-${boxKey}`);
    const named = (qualifier: string | null) => [qualifier, box && formatBoxHeight(box)].filter(Boolean).join(', ') || null;
    const repCounts = [...new Set(own.map(({ result }) => result.reps ?? 0))];
    const loads = new Map(own.flatMap(({ load }) => (load ? [[loadKey(load), load] as const] : [])));
    return [
      ...lifted('heaviest-load', id('1-heaviest-load'), named(null), heavier, here),
      ...repCounts.flatMap((reps) =>
        lifted(
          'load-at-reps',
          id(`2-load-at-reps|${String(reps).padStart(4, '0')}`),
          named(formatReps(reps)),
          heavier,
          (observation) => here(observation) && observation.result.reps === reps,
        ),
      ),
      ...(exercise.loadBasis === 'bodyweight' ? [...loads] : []).flatMap(([key, load]) =>
        lifted(
          'reps-at-load',
          id(`3-reps-at-load|${key}`),
          named(formatLoad(load)),
          (a, b) => (a.result.reps ?? 0) - (b.result.reps ?? 0),
          (observation) => here(observation) && observation.load !== null && loadKey(observation.load) === key,
        ),
      ),
    ];
  });
  return [
    ...onEachBox,
    ...estimatedRecord(dataset, exercise, identity),
  ];
}

function estimatedRecord(dataset: Dataset, exercise: Exercise, identity: AthleteRecord['exercise']): AthleteRecord[] {
  const { metric, top } = rankEstimates(dataset, exercise.id, 'best');
  if (metric.status === 'insufficient' || !top) return [];
  const { best, previous } = top;
  return [
    {
      id: `${exercise.id}|4-estimated-max`,
      kind: 'estimated',
      category: 'estimated-max',
      exercise: identity,
      qualifier: null,
      localDate: best.source.localDate,
      performance: toPerformance(dataset, best),
      metric,
      previous: previous && { performance: toPerformance(dataset, previous), source: previous.source },
    },
  ];
}

export interface RecordPage extends Page<AthleteRecord> {
  asOf: string;
}

/** `list_records`: one page of current records in a stable order. */
export function listRecords(
  source: AnalyticsSource,
  query: { exercise?: ExerciseId | undefined } & PageQuery = {},
): RecordPage {
  const dataset = prepare(source);
  return { asOf: dataset.asOf, ...paginate(computeRecords(dataset, query), (record) => record.id, query) };
}

/** Records one session currently holds that beat an earlier result. For celebrations and session recaps. */
export function recordsSetInSession(source: AnalyticsSource, query: { sessionId: Id }): AthleteRecord[] {
  return computeRecords(source).filter(
    ({ metric, previous }) => previous !== null && metric.sourceIds[0]?.sessionId === query.sessionId,
  );
}
