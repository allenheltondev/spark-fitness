import {
  isWeightKind,
  lengthUnitOf,
  localDateInZone,
  LengthUnitSchema,
  metricInUnit,
  MetricCorrectionSchema,
  MetricInputSchema,
  MetricKindSchema,
  validateSchema,
  WeightUnitSchema,
  type AthleteProfile,
  type BodyMetric,
  type LengthUnit,
  type LocalDate,
  type MetricKind,
  type MetricUnit,
  type WeightUnit,
} from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { newOperationId, type ApiClient } from '../api';
import { errorsOf, Field, SaveStatus, TextInput, toNumber } from './fields';
import { inputOf } from './useProfile';
import { useSave } from './useSave';

export const KIND_NAMES: Record<MetricKind, string> = {
  'body-weight': 'Body weight',
  waist: 'Waist',
  chest: 'Chest',
  hips: 'Hips',
  arm: 'Arm',
  thigh: 'Thigh',
};

interface Units {
  weight: WeightUnit;
  length: LengthUnit;
}

interface Entry {
  value: string;
  unit: MetricUnit;
  observedOn: string;
}

const formatDate = (date: LocalDate) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

export function MeasurementsCard({ api, profile }: { api: ApiClient; profile: AthleteProfile | null }) {
  const [kind, setKind] = useState<MetricKind>('body-weight');
  const [reloads, setReloads] = useState(0);
  const units = { weight: inputOf(profile).preferredUnit, length: lengthUnitOf(inputOf(profile)) };
  const today = localDateInZone(new Date(), inputOf(profile).timeZone);
  return (
    <Card title="Body weight and measurements">
      <p className="settings__hint">Optional and private. Only you, and a coach you grant sensitive access, can see these.</p>
      <Field label="Measurement">
        {(props) => (
          <select {...props} value={kind} onChange={(event) => setKind(event.target.value as MetricKind)}>
            {MetricKindSchema.options.map((option) => (
              <option key={option} value={option}>
                {KIND_NAMES[option]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <History
        key={`${kind}-${reloads}`}
        api={api}
        kind={kind}
        units={units}
        today={today}
        reload={() => setReloads((value) => value + 1)}
      />
    </Card>
  );
}

interface HistoryProps {
  api: ApiClient;
  kind: MetricKind;
  units: Units;
  today: LocalDate;
  reload: () => void;
}

function History({ api, kind, units, today, reload }: HistoryProps) {
  const [items, setItems] = useState<BodyMetric[]>();
  const [cursor, setCursor] = useState<string>();
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    (after?: string) =>
      api.listBodyMetrics(kind, { limit: 10, ...(after && { cursor: after }) }).then(
        (page) => {
          setItems((known) => {
            const fresh = new Set(page.items.map(({ id }) => id));
            return [...(after ? (known ?? []).filter(({ id }) => !fresh.has(id)) : []), ...page.items];
          });
          setCursor(page.nextCursor);
          setFailed(false);
        },
        () => setFailed(true),
      ),
    [api, kind],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const refresh = () => load();

  return (
    <>
      <AddForm api={api} kind={kind} units={units} today={today} saved={refresh} reload={reload} />
      <h3>History</h3>
      {failed && (
        <div role="alert" className="settings__notice">
          <p>Could not load your history.</p>
          <Button variant="secondary" block onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      )}
      {!items && !failed && <p role="status">Loading…</p>}
      {items?.length === 0 && <p className="settings__hint">Nothing recorded yet.</p>}
      <ul className="settings__history" aria-label={`${KIND_NAMES[kind]} history`}>
        {items?.map((metric) => (
          <MetricRow key={metric.id} api={api} metric={metric} units={units} today={today} changed={refresh} reload={reload} />
        ))}
      </ul>
      {cursor && (
        <Button variant="quiet" block onClick={() => void load(cursor)}>
          Show older
        </Button>
      )}
    </>
  );
}

function EntryFields({
  kind,
  entry,
  today,
  errors,
  onChange,
}: {
  kind: MetricKind;
  entry: Entry;
  today: LocalDate;
  errors: Map<string, string>;
  onChange: (entry: Entry) => void;
}) {
  const units = isWeightKind(kind) ? WeightUnitSchema.options : LengthUnitSchema.options;
  return (
    <>
      <div className="settings__row">
        <TextInput
          label={KIND_NAMES[kind]}
          inputMode="decimal"
          value={entry.value}
          onChange={(event) => onChange({ ...entry, value: event.target.value })}
          error={errors.get('value')}
        />
        <Field label="Unit" error={errors.get('unit')}>
          {(props) => (
            <select {...props} value={entry.unit} onChange={(event) => onChange({ ...entry, unit: event.target.value as MetricUnit })}>
              {units.map((unit) => (
                <option key={unit}>{unit}</option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <TextInput
        label="Date"
        type="date"
        max={today}
        value={entry.observedOn}
        onChange={(event) => onChange({ ...entry, observedOn: event.target.value })}
        error={errors.get('observedOn')}
      />
    </>
  );
}

/** The button that was used is gone, so focus moves to its replacement. */
const focus = (node: HTMLElement | null) => node?.focus();

const ENTRY_PATHS = ['value', 'unit', 'observedOn'];

function AddForm({
  api,
  kind,
  units,
  today,
  saved,
  reload,
}: {
  api: ApiClient;
  kind: MetricKind;
  units: Units;
  today: LocalDate;
  saved: () => Promise<void>;
  reload: () => void;
}) {
  const preferred = isWeightKind(kind) ? units.weight : units.length;
  // Null follows the preferred unit and today, even if the profile loads or changes afterwards. A typed number
  // keeps the unit it was typed in: 190 lb must never become 190 kg.
  const [draft, setDraft] = useState<{ value: string; unit: MetricUnit | null; picked: boolean; observedOn: string | null }>({
    value: '',
    unit: null,
    picked: false,
    observedOn: null,
  });
  const entry = { value: draft.value, unit: draft.unit ?? preferred, observedOn: draft.observedOn ?? today };
  const { state, run, invalid, reset } = useSave();
  // Kept until the entry is saved, so that a retry cannot record it twice.
  const [id, setId] = useState(newOperationId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = toNumber(entry.value);
    const checked = validateSchema(MetricInputSchema, { id, kind, value, unit: entry.unit, observedOn: entry.observedOn });
    if (!checked.ok) return invalid(checked.issues);
    const done = await run(
      checked.value,
      (operationId) => api.logBodyMetric({ operationId, expectedRevision: 0, payload: checked.value }),
      'Added',
    );
    if (!done) return;
    setDraft({ value: '', unit: draft.picked ? draft.unit : null, picked: draft.picked, observedOn: null });
    setId(newOperationId());
    await saved();
  }

  return (
    <form className="settings__form" aria-label="Add a measurement" onSubmit={(event) => void submit(event)} noValidate>
      <EntryFields
        kind={kind}
        entry={entry}
        today={today}
        errors={errorsOf(state)}
        onChange={(next) => {
          reset();
          const picked = draft.picked || next.unit !== entry.unit;
          setDraft({
            value: next.value,
            unit: picked || next.value.trim() ? next.unit : null,
            picked,
            observedOn: next.observedOn === today ? null : next.observedOn,
          });
        }}
      />
      <Button type="submit" block disabled={state.status === 'saving'}>
        Add entry
      </Button>
      <SaveStatus state={state} shown={ENTRY_PATHS} onReload={reload} />
    </form>
  );
}

function MetricRow({
  api,
  metric,
  units,
  today,
  changed,
  reload,
}: {
  api: ApiClient;
  metric: BodyMetric;
  units: Units;
  today: LocalDate;
  changed: () => Promise<void>;
  reload: () => void;
}) {
  const [mode, setMode] = useState<'view' | 'correct' | 'remove'>('view');
  const [entry, setEntry] = useState<Entry>({ value: '', unit: metric.unit, observedOn: metric.observedOn });
  const { state, run, invalid, reset } = useSave();
  const display = metricInUnit(metric, units);
  const date = formatDate(metric.observedOn);
  const expectedRevision = metric.revision;

  function startCorrecting() {
    reset();
    setEntry({ value: String(metric.value), unit: metric.unit, observedOn: metric.observedOn });
    setMode('correct');
  }

  async function correct(event: FormEvent) {
    event.preventDefault();
    const payload = { value: toNumber(entry.value), unit: entry.unit, observedOn: entry.observedOn };
    const checked = validateSchema(MetricCorrectionSchema, payload);
    // A correction may omit fields, but an emptied box is a mistake, not an omission.
    if (payload.value === undefined) {
      return invalid([{ path: 'value', severity: 'error', code: 'invalid_type', message: '', remediation: '' }]);
    }
    if (!checked.ok) return invalid(checked.issues);
    const done = await run(
      [metric.id, expectedRevision, checked.value],
      (operationId) => api.correctBodyMetric(metric.id, { operationId, expectedRevision, payload: checked.value }),
    );
    if (!done) return;
    setMode('view');
    await changed();
  }

  async function remove() {
    const done = await run([metric.id, expectedRevision, 'void'], (operationId) =>
      api.voidBodyMetric(metric.id, { operationId, expectedRevision, payload: {} }),
    );
    if (done) await changed();
  }

  return (
    <li>
      <p>
        <strong className="settings__value">
          {display.value} {display.unit}
        </strong>{' '}
        <span>{date}</span>
      </p>
      {display.unit !== metric.unit && (
        <p className="settings__hint">
          Entered as {metric.value} {metric.unit}
        </p>
      )}
      {metric.revision > 1 && <p className="settings__hint">Corrected</p>}
      {mode === 'view' && (
        <div className="settings__actions">
          <Button variant="quiet" aria-label={`Correct ${date}`} onClick={startCorrecting}>
            Correct
          </Button>
          <Button variant="quiet" aria-label={`Remove ${date}`} onClick={() => setMode('remove')}>
            Remove
          </Button>
        </div>
      )}
      {mode === 'remove' && (
        <div className="settings__actions">
          <Button variant="secondary" disabled={state.status === 'saving'} onClick={() => void remove()} ref={focus}>
            Confirm remove
          </Button>
          <Button variant="quiet" onClick={() => setMode('view')}>
            Keep
          </Button>
        </div>
      )}
      {mode === 'correct' && (
        <form className="settings__form" aria-label={`Correct ${date}`} onSubmit={(event) => void correct(event)} noValidate>
          <EntryFields
            kind={metric.kind}
            entry={entry}
            today={today}
            errors={errorsOf(state)}
            onChange={(next) => {
              reset();
              setEntry(next);
            }}
          />
          <div className="settings__actions">
            <Button type="submit" disabled={state.status === 'saving'}>
              Save correction
            </Button>
            <Button variant="quiet" onClick={() => setMode('view')}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <SaveStatus state={state} shown={ENTRY_PATHS} onReload={reload} />
    </li>
  );
}
