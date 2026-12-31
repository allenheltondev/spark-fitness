import {
  EquipmentSchema,
  feasibleLoads,
  LoadingSchema,
  type Equipment,
  type LengthUnit,
  type WeightUnit,
} from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useState, type FormEvent } from 'react';
import { Choice, errorsOf, Field, SaveStatus, TextInput } from './fields';
import {
  EQUIPMENT_NAMES,
  fromDraft,
  newEquipment,
  profileIssues,
  toDraft,
  type EquipmentDraft,
  type LoadingType,
} from './profileForms';
import type { ProfileCardProps } from './UnitsCard';
import { inputOf } from './useProfile';
import { useSave } from './useSave';

const LOADING_TYPES: readonly (readonly [LoadingType, string])[] = [
  ['none', 'No weights to set'],
  ['steps', 'Even steps'],
  ['plates', 'Bar and plates'],
  ['fixed', 'Set weights'],
];

export function EquipmentCard({ profile, save, reload }: ProfileCardProps) {
  const unit = profile?.preferredUnit ?? 'lb';
  const [items, setItems] = useState(() => (profile?.equipment ?? []).map((item) => toDraft(item, unit)));
  /** The one just added opens by itself. */
  const [added, setAdded] = useState<Equipment>();
  const { state, run, invalid, reset } = useSave();
  const errors = errorsOf(state);
  const shown: string[] = [];
  const errorAt = (path: string) => {
    shown.push(path);
    return errors.get(path);
  };

  function change(index: number, changes: Partial<EquipmentDraft>) {
    reset();
    setItems((all) => all.map((item, i) => (i === index ? { ...item, ...changes } : item)));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const changes = { equipment: items.map(fromDraft) };
    const issues = profileIssues({ ...inputOf(profile), ...changes });
    if (issues.length > 0) return invalid(issues);
    void run(changes, (operationId) => save(operationId, changes));
  }

  const missing = EquipmentSchema.options.filter((option) => !items.some(({ equipment }) => equipment === option));

  return (
    <Card title="Equipment and increments">
      <form className="settings__form" onSubmit={submit} noValidate>
        {items.length === 0 && <p className="settings__hint">Nothing listed yet. Add what you can train with.</p>}
        {items.map((item, index) => (
          <EquipmentFields
            key={item.equipment}
            item={item}
            startOpen={item.equipment === added}
            invalid={[...errors.keys()].some((path) => path.startsWith(`equipment[${index}]`))}
            change={(changes) => change(index, changes)}
            error={(field) => errorAt(`equipment[${index}].${field}`)}
            remove={() => {
              reset();
              setItems((all) => all.filter((_, i) => i !== index));
            }}
          />
        ))}
        {missing.length > 0 && (
          <Field label="Add equipment">
            {(props) => (
              <select
                {...props}
                value=""
                onChange={(event) => {
                  reset();
                  const equipment = event.target.value as Equipment;
                  setAdded(equipment);
                  setItems((all) => [...all, newEquipment(equipment, unit)]);
                }}
              >
                <option value="" disabled>
                  Choose…
                </option>
                {missing.map((option) => (
                  <option key={option} value={option}>
                    {EQUIPMENT_NAMES[option]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <Button type="submit" block disabled={state.status === 'saving'}>
          Save equipment
        </Button>
        <SaveStatus state={state} shown={shown} onReload={reload} />
      </form>
    </Card>
  );
}

interface EquipmentFieldsProps {
  item: EquipmentDraft;
  startOpen: boolean;
  /** Something in it needs fixing, so it opens. */
  invalid: boolean;
  change: (changes: Partial<EquipmentDraft>) => void;
  error: (field: string) => string | undefined;
  remove: () => void;
}

function EquipmentFields({ item, startOpen, invalid, change, error, remove }: EquipmentFieldsProps) {
  const [open, setOpen] = useState(startOpen);
  const name = EQUIPMENT_NAMES[item.equipment];
  const number = (field: 'min' | 'max' | 'step' | 'bar', label: string) => (
    <TextInput
      label={label}
      inputMode="decimal"
      value={item[field]}
      onChange={(event) => change({ [field]: event.target.value })}
      error={error(`loading.${field}`)}
    />
  );
  const plate = (index: number, field: 'weight' | 'pairs', value: string) =>
    change({ plates: item.plates.map((row, i) => (i === index ? { ...row, [field]: value } : row)) });

  return (
    <details
      className="settings__item"
      aria-label={name}
      open={open || invalid}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="settings__row-text">
          <strong>{name}</strong>
          <LoadPreview item={item} />
        </span>
      </summary>
      {item.equipment !== 'rack' && item.equipment !== 'bench' && (
        <Field label="How it loads">
          {(props) => (
            <select {...props} value={item.type} onChange={(event) => change({ type: event.target.value as LoadingType })}>
              {LOADING_TYPES.map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      {item.type !== 'none' && (
        <Choice<WeightUnit>
          legend="Marked in"
          name="unit"
          options={[['lb', 'lb'], ['kg', 'kg']]}
          value={item.unit}
          onChange={(unit) => change({ unit })}
        />
      )}
      {item.type === 'steps' && (
        <div className="settings__row">
          {number('min', 'Lightest')}
          {number('max', 'Heaviest')}
          {number('step', 'Step')}
        </div>
      )}
      {item.type === 'steps' && (item.equipment === 'dumbbells' || item.equipment === 'kettlebell') && (
        <Choice<'rack' | 'adjustable'>
          legend="Changing weight"
          name="adjustable"
          options={[['rack', 'Pick up another'], ['adjustable', 'Adjust the same ones']]}
          value={item.adjustable ? 'adjustable' : 'rack'}
          onChange={(value) => change({ adjustable: value === 'adjustable' })}
        />
      )}
      {item.type === 'plates' && (
        <>
          {number('bar', 'Bar weight')}
          {item.plates.map((row, index) => (
            <div className="settings__row" key={index}>
              <TextInput
                label={`Plate ${index + 1}`}
                inputMode="decimal"
                value={row.weight}
                onChange={(event) => plate(index, 'weight', event.target.value)}
                error={error(`loading.plates[${index}].weight`)}
              />
              <TextInput
                label="Pairs"
                inputMode="numeric"
                value={row.pairs}
                onChange={(event) => plate(index, 'pairs', event.target.value)}
                error={error(`loading.plates[${index}].pairs`)}
              />
              <Button
                variant="quiet"
                aria-label={`Remove plate ${index + 1}`}
                onClick={() => change({ plates: item.plates.filter((_, i) => i !== index) })}
              >
                ✕
              </Button>
            </div>
          ))}
          <Button variant="quiet" block onClick={() => change({ plates: [...item.plates, { weight: '', pairs: '1' }] })}>
            Add plate size
          </Button>
        </>
      )}
      {item.type === 'fixed' && (
        <>
          <TextInput
            label="Weights"
            value={item.loads}
            onChange={(event) => change({ loads: event.target.value })}
            error={error('loading.loads') ?? (error('loading.loads[0]') && 'Use numbers separated by commas')}
            hint="Separate with commas, such as 16, 24, 32"
          />
          {(item.equipment === 'kettlebell' || item.equipment === 'dumbbells' || item.singles) && (
            <TextInput
              label="Weights you have only one of"
              value={item.singles}
              onChange={(event) => change({ singles: event.target.value })}
              error={error('loading.singles') ?? error('loading.singles[0]')}
              hint="Leave empty if you have two of each"
            />
          )}
          {item.equipment === 'medicine-ball' && (
            <TextInput
              label="Safe to slam"
              value={item.slamRated}
              onChange={(event) => change({ slamRated: event.target.value })}
              error={error('loading.slamRated') ?? error('loading.slamRated[0]')}
              hint="Weights made for slams, or none. Leave empty if you are not sure"
            />
          )}
        </>
      )}
      {item.equipment === 'box' && (
        <>
          <TextInput
            label="Heights"
            value={item.heights}
            onChange={(event) => change({ heights: event.target.value })}
            error={error('heights.values') ?? (error('heights.values[0]') && 'Use numbers separated by commas')}
            hint="Separate with commas"
          />
          <Choice<LengthUnit>
            legend="Height in"
            name="height-unit"
            options={[['in', 'in'], ['cm', 'cm']]}
            value={item.heightUnit}
            onChange={(heightUnit) => change({ heightUnit })}
          />
        </>
      )}
      <TextInput
        label="When or where (optional)"
        maxLength={200}
        value={item.note}
        onChange={(event) => change({ note: event.target.value })}
        error={error('note')}
      />
      <Button variant="quiet" block onClick={remove}>
        Remove {name.toLowerCase()}
      </Button>
    </details>
  );
}

function LoadPreview({ item }: { item: EquipmentDraft }) {
  const parsed = LoadingSchema.safeParse(fromDraft(item).loading);
  if (!parsed.success) return null;
  const loads = feasibleLoads(parsed.data);
  if (loads.length === 0) return null;
  const range = loads.length === 1 ? `${loads[0]}` : `${loads[0]} to ${loads.at(-1)}`;
  return (
    <span className="settings__hint">
      Makes {range} {item.unit} ({loads.length} {loads.length === 1 ? 'load' : 'loads'})
    </span>
  );
}
