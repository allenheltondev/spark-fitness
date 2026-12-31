import {
  boxHeightCm,
  compareWeights,
  convertWeight,
  estimateWorkoutMinutes,
  feasibleLoads,
  flattenWorkout,
  formatBoxHeight,
  formatLoad,
  formatPath,
  isBallSlam,
  isSameBox,
  loadedImplement,
  normalizeLoad,
  roundDownToIncrement,
  roundForDisplay,
  setRole,
  slamRatingUnknown,
} from '@spark/domain';
import type { AthleteProfile, BoxHeight, Energy, Equipment, EquipmentItem, Exercise, Load, Movement, PlanDiagnostic, SetTarget, Workout, WorkoutStep } from '@spark/domain';
import type { AnalyticsSource, Dataset } from './dataset';
import { findExercise, prepare } from './dataset';
import { currentBodyWeight, missingEquipment, shortestRest, workTarget } from './targets';
import type { TargetFlagCode, WorkedTarget } from './targets';

/** Version of every threshold below. README.md explains each one. */
export const PLAN_CHECK_VERSION = 'plan-check-v2';

export const PLAN_RULES = {
  /** A prescribed load this far above the evidence is a warning, then an error. */
  loadMargin: { warning: 0.05, error: 0.15 },
  /** Loaded sets at this effort or above need rest. */
  heavyRpe: 8,
  heavyRestSeconds: 90,
  /** Time to change the weight on an implement between two movements that share it. */
  changeSeconds: { barbell: 60, adjustable: 20 },
  /** Singles above this effort are attempts at a max. */
  maxSingleRpe: 9,
  /** Effort each energy goes with. Energy is focus within the effort cap, never permission to pass it. */
  energyRpe: {
    chill: { min: 1, max: 6 },
    excited: { min: 5, max: 8 },
    determined: { min: 6, max: 9 },
    ember: { min: 7, max: 9.5 },
    ignition: { min: 8, max: 9.5 },
  } satisfies Record<Energy, { min: number; max: number }>,
} as const;

export type PlanProfile = Pick<AthleteProfile, 'equipment' | 'availability'>;

/** Weights are shown to 0.1, so a converted load typed from the screen still counts as the real one. */
const DISPLAY_ERROR = 0.05 + 1e-6;

/** Candidate warnings worth repeating beside a plan, with what to do about them. */
const FLAG_REMEDIATION: Partial<Record<TargetFlagCode, string>> = {
  recent_miss: 'Repeat or lower the load until the athlete explains the miss',
  discomfort: 'Ask the athlete before prescribing this movement. Do not diagnose',
  form_breakdown: 'Hold the load until the reps are clean',
  assisted: 'Base the load on unassisted reps',
  stale_evidence: 'Ask about training since then before using the load',
  below_bodyweight: 'Lower the reps per set, or choose an assisted variant',
};

/** Checks one structurally valid workout against the athlete's history, equipment and time. Paths are relative to it. */
export function evaluateWorkoutTargets(source: AnalyticsSource, workout: Workout, profile: PlanProfile): PlanDiagnostic[] {
  return new WorkoutCheck(prepare(source), workout, profile).run();
}

class WorkoutCheck {
  private readonly found: PlanDiagnostic[] = [];
  private readonly worked = new Map<string, WorkedTarget>();
  private readonly steps: WorkoutStep[];

  constructor(
    private readonly dataset: Dataset,
    private readonly workout: Workout,
    private readonly profile: PlanProfile,
  ) {
    this.steps = flattenWorkout(workout);
  }

  run(): PlanDiagnostic[] {
    this.checkTime();
    this.workout.blocks.forEach((block, b) =>
      block.movements.forEach((movement, m) => this.checkMovement(movement, ['blocks', b, 'movements', m])),
    );
    this.checkChanges();
    this.checkNotes();
    return this.found;
  }

  private add(path: PropertyKey[], severity: PlanDiagnostic['severity'], code: string, message: string, remediation: string, suggestedLoad?: Load) {
    this.found.push({ path: formatPath(path), severity, code, message, remediation, ...(suggestedLoad && { suggestedLoad }) });
  }

  private checkTime() {
    const limit = this.profile.availability?.sessionMinutes;
    if (limit === undefined) return;
    const derived = estimateWorkoutMinutes(this.workout);
    const stated = this.workout.estimatedMinutes ?? 0;
    const minutes = Math.max(derived, stated);
    if (minutes <= limit) return;
    const basis = stated >= derived ? 'as the plan states' : 'from its sets and rest, without setup';
    this.add(
      this.workout.estimatedMinutes === undefined ? [] : ['estimatedMinutes'],
      'warning',
      'duration_over_availability',
      `The session takes about ${minutes} minutes, ${basis}. The athlete usually has ${limit}`,
      'Cut sets or rest, or agree on a longer session',
    );
  }

  private checkMovement(movement: Movement, path: PropertyKey[]) {
    const exercise = findExercise(this.dataset, movement.exercise);
    if (!exercise) return;
    const { equipment } = this.profile;
    const missing = missingEquipment(exercise, equipment);
    if (missing.length > 0) {
      this.add([...path, 'exercise'], 'error', 'equipment_unavailable', `${exercise.name} needs ${missing.join(' and ')}, which the athlete does not have`, 'Choose a movement for the listed equipment, or update the profile');
    }
    const implement = loadedImplement(exercise);
    const item = equipment?.find((entry) => entry.equipment === implement);
    if (implement && missing.length === 0 && !item?.loading && movement.sets.some(({ load }) => load)) {
      this.add([...path, 'exercise'], 'info', 'increments_unknown', `The loads the athlete’s ${implement} can make are not recorded`, 'Ask which weights exist and add them to the profile');
    }

    // Holds whether or not the plan names a load, since the athlete could not choose one either.
    const none = missing.length === 0 && item?.loading && feasibleLoads(item.loading, exercise).length === 0;
    if (none) {
      const [message, remediation] = isBallSlam(exercise)
        ? ['None of the athlete’s medicine balls is rated for slams', 'Choose a throw instead']
        : [`This needs two of the same ${item.equipment}, and the athlete has one of each`, 'Choose a movement that uses one'];
      this.add([...path, 'exercise'], 'error', 'equipment_unavailable', message, remediation);
    }

    const work = movement.sets.filter((target) => setRole(target) === 'work');
    const once = new Set<string>();
    /** Facts about the movement rather than one set. */
    const note = (severity: PlanDiagnostic['severity'], code: string, message: string, remediation: string) => {
      if (once.has(code)) return;
      once.add(code);
      this.add(path, severity, code, message, remediation);
    };

    if (missing.length === 0 && isBallSlam(exercise) && (item === undefined || slamRatingUnknown(item))) {
      note('warning', 'slam_rating_unknown', 'Which of the athlete’s medicine balls can be slammed is not recorded', 'Ask, and add slamRated to the profile, before prescribing slams');
    }
    const heights = equipment?.find((entry) => entry.equipment === 'box')?.heights;

    movement.sets.forEach((target, s) => {
      const at = [...path, 'sets', s];
      if (heights && exercise.equipment.includes('box')) {
        if (!target.boxHeight) note('info', 'box_height_unspecified', 'The box height is not prescribed', 'Add boxHeight, so that the athlete knows and later sessions compare');
        else this.checkHeight(target.boxHeight, heights, [...at, 'boxHeight']);
      }
      if (target.load && item?.loading && !none) this.checkIncrement(target.load, item, item.loading, exercise, [...at, 'load']);
      if (setRole(target) !== 'work') return;
      this.checkEffort(target, at);
      if (exercise.loadBasis === 'none') return;
      if (target.reps === undefined) {
        if (target.load) note('info', 'measure_not_estimated', 'Loads for work by time or distance are not checked against history', 'Compare with get_exercise_history');
        return;
      }
      if (target.load && target.targetRpe === undefined) {
        note('info', 'effort_unspecified', 'Sets with a load have no effort cap', 'Add targetRpe so that the athlete knows how hard to go');
      }
      this.checkEvidence(exercise, target, work, at, note);
    });
    this.checkRest(movement, work, path);
  }

  private checkIncrement(load: Load, item: EquipmentItem, loading: NonNullable<EquipmentItem['loading']>, exercise: Exercise, path: PropertyKey[]) {
    const inUnit = (value: number) => {
      const converted = convertWeight(value, loading.unit, load.unit);
      return loading.unit === load.unit ? converted : roundForDisplay(converted);
    };
    const nearest = roundDownToIncrement({ value: load.value + DISPLAY_ERROR, unit: load.unit }, item, exercise);
    if (nearest.feasible && Math.abs(convertWeight(nearest.load.value, loading.unit, load.unit) - load.value) <= DISPLAY_ERROR) return;
    const below = roundDownToIncrement(load, item, exercise);
    if (below.feasible) {
      const suggested = { ...load, value: inUnit(below.load.value) };
      this.add(path, 'error', 'load_not_feasible', `The athlete’s ${item.equipment} cannot make ${formatLoad(load)}${loading.type !== 'fixed' ? '' : isBallSlam(exercise) && loading.slamRated ? ' for slams' : exercise.implementCount === 2 && loading.singles?.length ? ' with two' : ''}`, `Use ${formatLoad(suggested)}, the nearest load below`, suggested);
      return;
    }
    const lightest = feasibleLoads(loading, exercise)[0];
    const remediation = lightest === undefined ? 'Use another movement' : `The lightest is ${formatLoad({ ...load, value: inUnit(lightest) })}. Use that only if it suits the athlete, or choose another movement`;
    this.add(path, 'error', 'load_below_minimum', `The athlete’s ${item.equipment} cannot go as light as ${formatLoad(load)}`, remediation);
  }

  private checkHeight(height: BoxHeight, { unit, values }: NonNullable<EquipmentItem['heights']>, path: PropertyKey[]) {
    const cm = boxHeightCm(height) + DISPLAY_ERROR;
    const known = values.map((value) => ({ value, unit })).sort((a, b) => a.value - b.value);
    if (known.some((box) => Math.abs(boxHeightCm(box) - boxHeightCm(height)) <= DISPLAY_ERROR)) return;
    const below = known.findLast((box) => boxHeightCm(box) <= cm);
    this.add(path, 'error', 'height_not_available', `The athlete has no ${formatBoxHeight(height)}`, below ? `Use the ${formatBoxHeight(below)}` : 'Choose another movement');
  }

  /** Inside a superset or circuit, an implement whose weight has to change between uses. */
  private checkChanges() {
    this.workout.blocks.forEach((block, b) => {
      if (block.type === 'solo') return;
      const last = new Map<string, WorkoutStep>();
      const told = new Set<string>();
      for (const step of this.steps.filter(({ blockId }) => blockId === block.id)) {
        const exercise = findExercise(this.dataset, step.target.exercise);
        const implement = exercise && loadedImplement(exercise);
        const { load } = step.target;
        if (!implement || !load) continue;
        const before = last.get(implement);
        last.set(implement, step);
        if (!before || told.has(step.movementId) || compareWeights(before.target.load!, load) === 0) continue;
        const needed = this.changeSeconds(implement);
        const rest = shortestRest(this.steps, [before, step]) ?? 0;
        if (rest >= needed) continue;
        told.add(step.movementId);
        this.add(
          ['blocks', b, 'movements', step.movementIndex, 'sets', step.round - 1, 'load'],
          'warning',
          'equipment_change',
          `The ${implement} goes from ${formatLoad(before.target.load!)} to ${formatLoad(load)} with ${rest} s of rest in between. Changing it takes about ${needed} s`,
          'Use one weight in this block, another implement, or a longer transition',
        );
      }
    });
  }

  private changeSeconds(implement: Equipment): number {
    const loading = this.profile.equipment?.find(({ equipment }) => equipment === implement)?.loading;
    if (loading?.type === 'fixed') return 0;
    if (implement === 'barbell') return PLAN_RULES.changeSeconds.barbell;
    return loading?.type === 'plates' || (loading?.type === 'steps' && loading.adjustable) ? PLAN_RULES.changeSeconds.adjustable : 0;
  }

  /** Repeats what the athlete said about when or where an item can be used. Only a person can judge it. */
  private checkNotes() {
    const told = new Set<Equipment>();
    this.workout.blocks.forEach((block, b) =>
      block.movements.forEach((movement, m) => {
        for (const { equipment, note } of this.profile.equipment ?? []) {
          if (!note || told.has(equipment) || !findExercise(this.dataset, movement.exercise)?.equipment.includes(equipment)) continue;
          told.add(equipment);
          this.add(['blocks', b, 'movements', m, 'exercise'], 'info', 'equipment_note', `The athlete noted about the ${equipment}: ${note.replace(/\.$/, '')}`, 'Check that this day fits');
        }
      }),
    );
  }

  private checkEffort({ energy, targetRpe, reps }: SetTarget, path: PropertyKey[]) {
    if (reps === 1 && (targetRpe === undefined || targetRpe > PLAN_RULES.maxSingleRpe)) {
      this.add([...path, 'targetRpe'], 'warning', 'max_attempt', 'This single has no reserve, so it is an attempt at a max', `Cap it at RPE ${PLAN_RULES.maxSingleRpe}, or confirm that the athlete chose to test a max`);
    }
    if (targetRpe === undefined) {
      if (energy === 'ignition') {
        this.add([...path, 'targetRpe'], 'warning', 'energy_without_cap', 'Ignition has no effort cap here', 'Add targetRpe. Ignition marks focus within the cap');
      }
      return;
    }
    const { min, max } = PLAN_RULES.energyRpe[energy];
    if (targetRpe > max) {
      this.add([...path, 'targetRpe'], 'warning', 'effort_above_energy', `RPE ${targetRpe} is more than ${energy} goes with, which is ${max} at most`, `Lower targetRpe to ${max}${energy === 'ignition' || energy === 'ember' ? '' : ' or use a stronger energy'}`);
    } else if (targetRpe < min) {
      this.add([...path, 'energy'], 'info', 'effort_below_energy', `RPE ${targetRpe} is less than ${energy} goes with, which starts at ${min}`, 'Use a calmer energy, or raise targetRpe if that is what you mean');
    }
  }

  private checkRest(movement: Movement, work: readonly SetTarget[], path: PropertyKey[]) {
    const own = this.steps.filter(({ movementId }) => movementId === movement.id);
    own.slice(0, -1).forEach((step, i) => {
      const { target } = step;
      if (!work.includes(target) || !target.load || (target.targetRpe ?? 0) < PLAN_RULES.heavyRpe) return;
      const rest = shortestRest(this.steps, [step, own[i + 1]!]) ?? 0;
      if (rest >= PLAN_RULES.heavyRestSeconds) return;
      this.add(
        [...path, 'sets', movement.sets.indexOf(target), 'restSeconds'],
        'warning',
        rest === 0 ? 'missing_rest' : 'short_rest',
        `${rest === 0 ? 'No rest' : `Only ${rest} s of rest`} before the next set, after a loaded set at RPE ${target.targetRpe}`,
        `Allow at least ${PLAN_RULES.heavyRestSeconds} s`,
      );
    });
  }

  private checkEvidence(
    exercise: Exercise,
    target: SetTarget,
    work: readonly SetTarget[],
    path: PropertyKey[],
    note: (severity: PlanDiagnostic['severity'], code: string, message: string, remediation: string) => void,
  ) {
    const { load, reps, targetRpe } = target;
    // A single at full effort has its own warning and no candidate. Without a cap, allow for nothing in reserve.
    const alike = work.filter((other) => other.reps === reps && other.targetRpe === targetRpe && isSameBox(other.boxHeight, target.boxHeight));
    const { target: result, raw } = this.work(exercise, target, alike);
    const { candidate } = result;
    for (const { code, message } of result.flags) {
      const remediation = FLAG_REMEDIATION[code];
      if (remediation) note('warning', code, message.replace(/\.$/, ''), remediation);
    }
    if (candidate.status === 'insufficient' && !raw) {
      // Plain bodyweight reps have no load to support.
      if (exercise.loadBasis === 'bodyweight' && !load) return;
      const { code, message } = candidate.missing;
      if (code === 'body_weight_unavailable') note('info', code, message.replace(/\.$/, ''), 'Ask the athlete to check the load');
      else if (code !== 'max_attempt') note('info', 'insufficient_evidence', message.replace(/\.$/, ''), 'Start light and log it, or ask the athlete what they can do');
      return;
    }
    if (!raw) return;
    if (candidate.method === 'target-carry-forward' && !exercise.strengthLift) {
      note('info', 'estimate_unsupported', `${exercise.name} has no strength estimate, so its loads are compared with the last completed ones`, 'Raise it in small steps');
    }
    if (!load) return;

    const prescribed = normalizeLoad(load, raw.unit);
    if (prescribed.value <= raw.value + DISPLAY_ERROR) return;
    const bodyWeight = raw.basis === 'bodyweight' ? currentBodyWeight(this.dataset) : 0;
    if (bodyWeight === undefined) {
      note('info', 'body_weight_unavailable', 'A load is above the last completed one. How far above depends on body weight, which is not available here', 'Ask the athlete to check the load');
      return;
    }
    const base = bodyWeight + raw.value;
    const above = base > 0 ? (prescribed.value - raw.value) / base : Infinity;
    const { warning, error } = PLAN_RULES.loadMargin;
    if (above <= warning) return;
    const supported = formatLoad(raw);
    const suggested = candidate.status === 'available' ? { ...raw, value: candidate.value } : undefined;
    const inUnit = suggested && (load.unit === raw.unit ? suggested : { ...normalizeLoad(suggested, load.unit), value: roundForDisplay(normalizeLoad(suggested, load.unit).value) });
    const cap = targetRpe === undefined ? 'with nothing in reserve' : `at RPE ${targetRpe}`;
    this.add(
      [...path, 'load'],
      // The last completed load says what was done, not what is possible, so passing it is never an error.
      above > error && candidate.method === 'target-epley-inverse' ? 'error' : 'warning',
      'load_above_evidence',
      `${formatLoad(load)} is well above the ${supported} that the evidence supports for ${alike.length} × ${reps} ${cap}`,
      inUnit ? `Use about ${formatLoad(inUnit)}, or explain the jump to the athlete` : 'Lower the load, or explain the jump to the athlete',
      inUnit,
    );
  }

  private work(exercise: Exercise, target: SetTarget, alike: readonly SetTarget[]): WorkedTarget {
    const reps = target.reps!;
    const own = this.steps.filter(({ target: other }) => alike.includes(other));
    const request = {
      exercise: exercise.id,
      sets: alike.length,
      reps,
      restSeconds: shortestRest(this.steps, own) ?? target.restSeconds,
      ...(target.boxHeight && exercise.equipment.includes('box') && { boxHeight: target.boxHeight }),
      ...(target.targetRpe === undefined ? { repsInReserve: 0 } : { targetRpe: target.targetRpe }),
    };
    const key = JSON.stringify(request);
    const known = this.worked.get(key) ?? workTarget(this.dataset, request, { equipment: this.profile.equipment });
    this.worked.set(key, known);
    return known;
  }
}
