import { comparabilityKey, formatBoxHeight, isSameBox, setRole } from '@spark/domain';
import type { Exercise } from '@spark/domain';
import type { Dataset, Observation } from './dataset';
import { otherVariants } from './dataset';
import { EXCLUSION_DETAILS } from './envelope';
import type { Exclusion, ExclusionReason } from './envelope';

/** Reasons to leave a performed set out. Empty means it qualifies. */
export type Rule = (observation: Observation) => ExclusionReason[];

/** Reps the athlete moved on a working set. Flags other than assistance stay visible on each point. */
export const liftedRule: Rule = ({ step, result, load }) => {
  if (!step) return ['unknown_target'];
  if (setRole(step.target) === 'warmup') return ['warmup'];
  const reasons: ExclusionReason[] = [];
  if (result.flags?.includes('assisted')) reasons.push('assisted');
  if (!load) reasons.push(result.load ? 'basis_mismatch' : 'load_unknown');
  if (result.reps === undefined) reasons.push('reps_unknown');
  return reasons;
};

/** Records and achieved totals also reject unsafe or failed reps: COACH.md says not to reward them. */
export const recordRule: Rule = (observation) => {
  const reasons = liftedRule(observation);
  if (reasons[0] === 'warmup' || reasons[0] === 'unknown_target') return reasons;
  const { flags, reps } = observation.result;
  if (flags?.includes('discomfort')) reasons.push('discomfort');
  if (flags?.includes('form-breakdown')) reasons.push('form_breakdown');
  if (reps === 0) reasons.push('no_reps');
  return reasons;
};

export const ESTIMATE_REPS = { min: 2, max: 8 } as const;

/** Clean, challenging work sets only. Unknown effort is never assumed to be hard. */
export const estimateRule: Rule = (observation) => {
  const { result, load } = observation;
  const reasons = recordRule(observation).filter((reason) => reason !== 'no_reps');
  if (reasons[0] === 'warmup' || reasons[0] === 'unknown_target') return reasons;
  if (result.reps === 1) return ['single'];
  if (load?.value === 0) reasons.push('no_load');
  if (result.reps !== undefined && (result.reps < ESTIMATE_REPS.min || result.reps > ESTIMATE_REPS.max)) {
    reasons.push('reps_out_of_range');
  }
  if (result.effort === undefined) reasons.push('effort_unknown');
  else if (result.effort === 'easy' || result.effort === 'solid') reasons.push('effort_below_hard');
  return reasons;
};

export interface Selection {
  /** Oldest first. */
  qualifying: Observation[];
  exclusions: Exclusion[];
}

export function exclude(reason: ExclusionReason, observation: Observation): Exclusion {
  return { reason, detail: EXCLUSION_DETAILS[reason], source: observation.source };
}

/**
 * Split one exact variant's sets by a rule. `relevant` drops sets that are outside the question,
 * such as another rep count, without calling them excluded.
 */
export function select(
  dataset: Dataset,
  exercise: Exercise,
  rule: Rule,
  relevant: (observation: Observation) => boolean = () => true,
): Selection {
  const key = comparabilityKey(exercise);
  const selection: Selection = { qualifying: [], exclusions: [] };
  for (const observation of dataset.sessions.flatMap((session) => session.observations)) {
    const { performed, step, result } = observation;
    if (performed && observation.key === key) {
      if (!relevant(observation)) continue;
      const reasons = rule(observation);
      if (reasons.length === 0) selection.qualifying.push(observation);
      else selection.exclusions.push(...reasons.map((reason) => exclude(reason, observation)));
    } else if ((step?.target.exercise ?? result.exercise) === exercise.id) {
      selection.exclusions.push(exclude(performed ? 'substituted' : 'skipped', observation));
    }
  }
  return selection;
}

/**
 * For one line over time. Work on different boxes does not compare, so a movement that uses one keeps to
 * the height of its latest qualifying set.
 */
export function selectOnLatestBox(
  dataset: Dataset,
  exercise: Exercise,
  rule: Rule,
  relevant?: (observation: Observation) => boolean,
): { selection: Selection; limitations: string[] } {
  const all = select(dataset, exercise, rule, relevant);
  if (!exercise.equipment.includes('box')) return { selection: all, limitations: [] };
  const latest = all.qualifying.at(-1)?.result.boxHeight;
  const selection = select(
    dataset,
    exercise,
    (observation) => {
      const reasons = rule(observation);
      return reasons.length > 0 || isSameBox(observation.result.boxHeight, latest) ? reasons : ['different_box'];
    },
    relevant,
  );
  return { selection, limitations: latest ? [`Only sets on the ${formatBoxHeight(latest)}, the latest used.`] : [] };
}

/** The winner by `compare`, keeping the earliest on ties, and what it displaced. */
export function pickBest(
  observations: readonly Observation[],
  compare: (a: Observation, b: Observation) => number,
): { best: Observation; previous: Observation | null } | null {
  let best: Observation | null = null;
  let previous: Observation | null = null;
  for (const observation of observations) {
    if (best && compare(observation, best) <= 0) continue;
    previous = best;
    best = observation;
  }
  return best && { best, previous };
}

/** Limits every movement metric shares: date window, excluded variants, basis and small samples. */
export function scopeLimitations(dataset: Dataset, exercise: Exercise): string[] {
  const limitations: string[] = [];
  const { from, to } = dataset.window;
  if (from !== undefined || to !== undefined) {
    limitations.push(`Only sessions ${from ? `from ${from}` : ''}${from && to ? ' ' : ''}${to ? `through ${to}` : ''} are included.`);
  }
  const others = otherVariants(dataset, exercise);
  if (others.length > 0) limitations.push(`Not compared with other variants: ${others.join(', ')}.`);
  if (exercise.loadBasis === 'per-hand') limitations.push('Loads are per hand, for one implement.');
  if (exercise.loadBasis === 'bodyweight') limitations.push('Loads are the change from body weight, not the total moved.');
  return limitations;
}

/** Explains an empty selection by naming why sets were left out. */
export function explainEmpty(exercise: Exercise, what: string, exclusions: readonly Exclusion[]): string {
  if (exclusions.length === 0) return `No ${what} of ${exercise.name} is logged in this period.`;
  const counts = new Map<ExclusionReason, number>();
  for (const { reason } of exclusions) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const reasons = [...counts].map(([reason, count]) => `${EXCLUSION_DETAILS[reason]} (${count})`);
  return `No ${what} of ${exercise.name} qualifies. Left out: ${reasons.join('; ')}.`;
}
