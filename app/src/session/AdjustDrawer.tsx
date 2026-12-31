import {
  getExercise,
  isPerformed,
  isSameLoad,
  targetMeasure,
  type ActualSet,
  type Effort,
  type ExerciseId,
  type LengthUnit,
  type Load,
  type Movement,
  type ResultFlag,
  type SetResult,
  type SetTarget,
  type WeightUnit,
} from '@spark/domain';
import { Button, Dialog } from '@spark/ui';
import { useId, useState } from 'react';
import { toNumber } from '../settings/fields';
import { exerciseName } from '../workout/format';
import { describeWork } from './format';
import { EffortChips } from './parts';

const FLAGS: readonly (readonly [ResultFlag, string])[] = [
  ['form-breakdown', 'Form broke down'],
  ['discomfort', 'Discomfort'],
  ['assisted', 'Had help'],
];

/** Between common box sizes. */
const BOX_STEP: Record<LengthUnit, number> = { in: 2, cm: 5 };

/** The smallest usual jump on common equipment. Any other value can be typed. */
const LOAD_STEP: Record<WeightUnit, number> = { lb: 5, kg: 2.5 };

const MEASURES = {
  reps: { label: 'Reps', step: 1, max: 1000 },
  duration: { label: 'Seconds', step: 5, max: 86_400 },
  distance: { label: 'Distance', step: 5, max: 1_000_000 },
} as const;

export interface AdjustDrawerProps {
  title: string;
  target: SetTarget;
  movement: Movement;
  /** What is recorded now. Without it the drawer starts at the target. */
  result?: SetResult | undefined;
  /** For work without a prescribed load. */
  unit: WeightUnit;
  /** Undefined when nothing differs from where the drawer started. */
  onSave: (actual: ActualSet | undefined) => void;
  onUndo?: (() => void) | undefined;
  onClose: () => void;
}

export function AdjustDrawer({ title, target, movement, result, unit: defaultUnit, onSave, onUndo, onClose }: AdjustDrawerProps) {
  const start = result && isPerformed(result) ? result : { ...target, effort: undefined, flags: undefined, feedback: undefined };
  const { kind } = targetMeasure(target);
  const startMeasure = kind === 'reps' ? start.reps : kind === 'duration' ? start.durationSeconds : start.distance?.value;
  const [exercise, setExercise] = useState<ExerciseId>(start.exercise);
  const [load, setLoad] = useState(start.load ? String(start.load.value) : '');
  const [measure, setMeasure] = useState(String(startMeasure ?? ''));
  const [box, setBox] = useState(start.boxHeight ? String(start.boxHeight.value) : '');
  const [effort, setEffort] = useState<Effort | null>(start.effort ?? null);
  const [flags, setFlags] = useState<readonly ResultFlag[]>(start.flags ?? []);
  const [feedback, setFeedback] = useState(start.feedback ?? '');

  const basis = getExercise(exercise)?.loadBasis ?? 'total';
  const unit = start.load?.unit ?? target.load?.unit ?? defaultUnit;
  const swapped = exercise !== start.exercise;
  const options = [...new Set([target.exercise, ...(movement.substitutions ?? []), start.exercise])];
  const usesBox = getExercise(exercise)?.equipment.includes('box') ?? false;
  const boxUnit = start.boxHeight?.unit ?? target.boxHeight?.unit ?? (unit === 'kg' ? 'cm' : 'in');
  const boxValue = usesBox ? toNumber(box) : undefined;
  const boxError = boxValue !== undefined && !(boxValue > 0 && boxValue <= 300) ? 'Enter a height above zero' : undefined;
  const { label, step, max } = MEASURES[kind];
  const measureValue = toNumber(measure);
  const loadValue = toNumber(load);
  const measureError =
    measureValue === undefined || !(measureValue >= 0 && measureValue <= max) || (kind === 'reps' && !Number.isInteger(measureValue))
      ? `Enter ${kind === 'reps' ? 'a whole number, zero or more' : 'zero or more'}`
      : undefined;
  const loadError =
    loadValue !== undefined && !(Math.abs(loadValue) <= 5000 && (loadValue >= 0 || basis === 'bodyweight'))
      ? 'Enter a weight, zero or more'
      : undefined;

  function changes(): ActualSet | undefined {
    const actual: ActualSet = {};
    if (swapped) actual.exercise = exercise;
    const nextLoad: Load | undefined = basis === 'none' || loadValue === undefined ? undefined : { value: loadValue, unit, basis };
    // Changing the exercise already clears the load and the box.
    if (nextLoad ? swapped || !start.load || !isSameLoad(nextLoad, start.load) : start.load && !swapped) actual.load = nextLoad ?? null;
    if (measureValue !== startMeasure) {
      if (kind === 'reps') actual.reps = measureValue!;
      if (kind === 'duration') actual.durationSeconds = measureValue!;
      if (kind === 'distance') actual.distance = { value: measureValue!, unit: start.distance!.unit };
    }
    if (boxValue !== (swapped ? undefined : start.boxHeight?.value)) actual.boxHeight = boxValue === undefined ? null : { value: boxValue, unit: boxUnit };
    if (effort !== (start.effort ?? null)) actual.effort = effort;
    if (flags.length !== (start.flags?.length ?? 0) || flags.some((flag) => !start.flags?.includes(flag))) {
      actual.flags = flags.length > 0 ? [...flags] : null;
    }
    if (feedback.trim() !== (start.feedback ?? '')) actual.feedback = feedback.trim() || null;
    return Object.keys(actual).length > 0 ? actual : undefined;
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="adjust"
        onSubmit={(event) => {
          event.preventDefault();
          if (!measureError && !loadError && !boxError) onSave(changes());
        }}
      >
        <p className="muted">
          {exerciseName(target.exercise)}. Target {describeWork(target)}
        </p>
        {options.length > 1 && (
          <fieldset className="chips">
            <legend>Movement</legend>
            {options.map((option) => (
              <Button
                key={option}
                variant="quiet"
                aria-pressed={option === exercise}
                onClick={() => {
                  setExercise(option);
                  // The old load belongs to the other movement.
                  setLoad(option === start.exercise && start.load ? String(start.load.value) : '');
                  setBox(option === start.exercise && start.boxHeight ? String(start.boxHeight.value) : '');
                }}
              >
                {exerciseName(option)}
              </Button>
            ))}
          </fieldset>
        )}
        <div className="adjust__fields">
          {basis !== 'none' && (
            <Stepper
              label={basis === 'bodyweight' ? 'Added weight' : 'Weight'}
              unit={basis === 'per-hand' ? `${unit} per hand` : unit}
              hint={basis === 'bodyweight' ? 'Below zero is assistance' : undefined}
              value={load}
              onChange={setLoad}
              step={LOAD_STEP[unit]}
              min={basis === 'bodyweight' ? -5000 : 0}
              error={loadError}
            />
          )}
          <Stepper
            label={label}
            unit={kind === 'distance' ? start.distance?.unit : undefined}
            value={measure}
            onChange={setMeasure}
            step={kind === 'distance' && ['km', 'mi'].includes(start.distance?.unit ?? '') ? 0.1 : step}
            min={0}
            error={measureError}
            whole={kind === 'reps'}
          />
          {usesBox && <Stepper label="Box height" unit={boxUnit} value={box} onChange={setBox} step={BOX_STEP[boxUnit]} min={0} error={boxError} />}
        </div>
        {result && <EffortChips legend="Effort" value={effort ?? undefined} onChange={setEffort} />}
        <fieldset className="chips">
          <legend>Anything to note? (optional)</legend>
          {FLAGS.map(([flag, text]) => (
            <Button
              key={flag}
              variant="quiet"
              aria-pressed={flags.includes(flag)}
              onClick={() => setFlags(flags.includes(flag) ? flags.filter((other) => other !== flag) : [...flags, flag])}
            >
              {text}
            </Button>
          ))}
        </fieldset>
        <label className="field">
          Feedback (optional)
          <input type="text" maxLength={1000} value={feedback} onChange={(event) => setFeedback(event.target.value)} autoComplete="off" />
        </label>
        <div className="dialog__actions adjust__actions">
          <Button type="submit" block disabled={Boolean(measureError ?? loadError ?? boxError)}>
            {result ? 'Save correction' : 'Save set'}
          </Button>
          <div className="row">
            {onUndo && (
              <Button variant="quiet" onClick={onUndo}>
                Undo this set
              </Button>
            )}
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

function Stepper({ label, unit, hint, value, onChange, step, min, error, whole = false }: {
  label: string;
  unit?: string | undefined;
  hint?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  step: number;
  min: number;
  error?: string | undefined;
  whole?: boolean;
}) {
  const id = useId();
  const current = toNumber(value);
  const by = (amount: number) => {
    const from = current !== undefined && Number.isFinite(current) ? current : 0;
    // Thousandths, because steps such as 0.1 do not add up exactly.
    onChange(String(Math.max(min, Math.round((from + amount) * 1000) / 1000)));
  };
  return (
    <div className="stepper">
      <label htmlFor={id}>
        {label}
        {unit && <span className="stepper__unit"> {unit}</span>}
      </label>
      <div className="stepper__controls">
        <Button variant="quiet" aria-label={`${label}: ${step} less`} disabled={(current ?? 0) <= min} onClick={() => by(-step)}>
          −
        </Button>
        <input
          id={id}
          type="text"
          inputMode={whole ? 'numeric' : 'decimal'}
          autoComplete="off"
          placeholder="–"
          value={value}
          aria-invalid={Boolean(error)}
          aria-describedby={error || hint ? `${id}-note` : undefined}
          onFocus={(event) => event.target.select()}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button variant="quiet" aria-label={`${label}: ${step} more`} onClick={() => by(step)}>
          +
        </Button>
      </div>
      {(error ?? hint) && (
        <p id={`${id}-note`} className={error ? 'stepper__error' : 'muted'}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}
