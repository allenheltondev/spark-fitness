import type { Weekday } from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useState, type FormEvent } from 'react';
import { errorsOf, SaveStatus, TextInput } from './fields';
import { availabilityDraft, availabilityOf, profileIssues, WEEKDAYS } from './profileForms';
import type { ProfileCardProps } from './UnitsCard';
import { inputOf } from './useProfile';
import { useSave } from './useSave';

export function AvailabilityCard({ profile, save, reload }: ProfileCardProps) {
  const [draft, setDraft] = useState(() => availabilityDraft(profile?.availability));
  const { state, run, invalid, reset } = useSave();
  const errors = errorsOf(state);
  const availability = availabilityOf(draft);
  const shown = ['availability.sessionMinutes'];

  function toggle(day: Weekday, on: boolean) {
    setDraft(({ days, ...rest }) => {
      const next = { ...days, [day]: { from: '', to: '' } };
      if (!on) delete next[day];
      return { ...rest, days: next };
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const changes = { availability };
    const issues = profileIssues({ ...inputOf(profile), ...changes });
    if (issues.length > 0) return invalid(issues);
    void run(changes, (operationId) => save(operationId, changes));
  }

  return (
    <Card title="Availability">
      <form className="settings__form" onSubmit={submit} onChange={reset} noValidate>
        <TextInput
          label="Usual session length (minutes)"
          inputMode="numeric"
          value={draft.sessionMinutes}
          onChange={(event) => setDraft({ ...draft, sessionMinutes: event.target.value })}
          error={errors.get('availability.sessionMinutes')}
        />
        {WEEKDAYS.map(([day, label]) => {
          const window = draft.days[day];
          // Errors are numbered by position among the chosen days.
          const index = availability.days.findIndex((chosen) => chosen.day === day);
          const time = (field: 'from' | 'to', name: string) => {
            const path = `availability.days[${index}].${field}`;
            shown.push(path);
            return (
              <TextInput
                label={`${label} ${name}`}
                type="time"
                value={window![field]}
                onChange={(event) => setDraft({ ...draft, days: { ...draft.days, [day]: { ...window!, [field]: event.target.value } } })}
                error={errors.get(path)}
              />
            );
          };
          return (
            <div key={day}>
              <label className="settings__check">
                <input type="checkbox" checked={Boolean(window)} onChange={(event) => toggle(day, event.target.checked)} />
                {label}
              </label>
              {window && (
                <div className="settings__row">
                  {time('from', 'from')}
                  {time('to', 'to')}
                </div>
              )}
            </div>
          );
        })}
        <p className="settings__hint">Times are optional.</p>
        <Button type="submit" block disabled={state.status === 'saving'}>
          Save availability
        </Button>
        <SaveStatus state={state} shown={shown} onReload={reload} />
      </form>
    </Card>
  );
}
