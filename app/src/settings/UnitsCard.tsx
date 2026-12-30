import { lengthUnitOf, type AthleteProfile, type LengthUnit, type WeightUnit } from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useId, useState, type FormEvent } from 'react';
import { Choice, errorsOf, SaveStatus, TextInput } from './fields';
import { profileIssues } from './profileForms';
import { inputOf, type SaveProfile } from './useProfile';
import { useSave } from './useSave';

export interface ProfileCardProps {
  profile: AthleteProfile | null;
  save: SaveProfile;
  reload: () => void;
}

export function UnitsCard({ profile, save, reload }: ProfileCardProps) {
  const initial = inputOf(profile);
  const [timeZone, setTimeZone] = useState(initial.timeZone);
  const [preferredUnit, setUnit] = useState<WeightUnit>(initial.preferredUnit);
  const [preferredLengthUnit, setLength] = useState<LengthUnit>(lengthUnitOf(initial));
  const { state, run, invalid, reset } = useSave();
  const zones = useId();
  const errors = errorsOf(state);

  function submit(event: FormEvent) {
    event.preventDefault();
    const changes = { timeZone: timeZone.trim(), preferredUnit, preferredLengthUnit };
    const issues = profileIssues({ ...inputOf(profile), ...changes });
    if (issues.length > 0) return invalid(issues);
    void run(changes, (operationId) => save(operationId, changes));
  }

  return (
    <Card title="Units and time zone">
      <form className="settings__form" onSubmit={submit} onChange={reset} noValidate>
        <TextInput
          label="Time zone"
          list={zones}
          value={timeZone}
          onChange={(event) => setTimeZone(event.target.value)}
          error={errors.get('timeZone')}
          hint="Decides which day it is. For example Europe/London."
          spellCheck={false}
          autoCapitalize="none"
        />
        <datalist id={zones}>
          {['UTC', ...Intl.supportedValuesOf('timeZone')].map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <Choice legend="Weight" name="weight" options={[['lb', 'Pounds (lb)'], ['kg', 'Kilograms (kg)']]} value={preferredUnit} onChange={setUnit} />
        <Choice legend="Length" name="length" options={[['in', 'Inches (in)'], ['cm', 'Centimetres (cm)']]} value={preferredLengthUnit} onChange={setLength} />
        <p className="settings__hint">Changes how numbers are shown. What you entered is kept as entered.</p>
        <Button type="submit" block disabled={state.status === 'saving'}>
          Save units
        </Button>
        <SaveStatus state={state} shown={['timeZone']} onReload={reload} />
      </form>
    </Card>
  );
}
