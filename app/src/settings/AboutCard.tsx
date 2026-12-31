import { lengthUnitOf, PERSONAL_PROFILE_FIELDS, type StrengthSex } from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useState, type FormEvent } from 'react';
import { Choice, errorsOf, SaveStatus, TextInput, toNumber } from './fields';
import { convertHeightDraft, heightDraft, heightIssues, heightOf, profileIssues, type HeightDraft } from './profileForms';
import type { ProfileCardProps } from './UnitsCard';
import { inputOf } from './useProfile';
import { useSave } from './useSave';

const SEXES = [
  ['female', 'Female'],
  ['male', 'Male'],
  ['undisclosed', 'Prefer not to say'],
] as const;

/** Optional facts. Birth year and height only inform a coach; the sex picks a strength-score formula. */
export function AboutCard({ profile, save, reload }: ProfileCardProps) {
  const preferred = lengthUnitOf(inputOf(profile));
  const [birthYear, setBirthYear] = useState(profile?.birthYear?.toString() ?? '');
  const [{ height, unit, seen }, setDraft] = useState(() => ({ height: heightDraft(profile?.height, preferred), unit: preferred, seen: preferred }));
  const setHeight = (next: HeightDraft) => setDraft({ height: next, unit, seen });
  const isUntouched = JSON.stringify(height) === JSON.stringify(heightDraft(profile?.height, unit));
  // The boxes change with the preferred unit, once, unless they hold something that cannot be converted.
  if (seen !== preferred) {
    const converted = isUntouched ? heightDraft(profile?.height, preferred) : convertHeightDraft(height, unit, preferred);
    setDraft(converted ? { height: converted, unit: preferred, seen: preferred } : { height, unit, seen: preferred });
  }
  const [strengthSex, setSex] = useState<StrengthSex | ''>(profile?.strengthSex ?? '');
  const { state, run, invalid, reset } = useSave();
  const errors = errorsOf(state);
  const heightError = errors.get('height.value') ?? errors.get('height');

  function submit(event: FormEvent) {
    event.preventDefault();
    // Untouched boxes keep the height as it was entered, not as it was rounded or converted.
    const changes = {
      birthYear: toNumber(birthYear),
      height: isUntouched ? profile?.height : heightOf(height, unit),
      strengthSex: strengthSex || undefined,
    };
    const parts = isUntouched ? [] : heightIssues(height, unit);
    const whole = profileIssues({ ...inputOf(profile), ...changes });
    // A wrong box explains more than the wrong total it makes.
    const issues = [...parts, ...whole.filter(({ path }) => parts.length === 0 || !path.startsWith('height'))];
    if (issues.length > 0) return invalid(issues);
    void run(changes, (operationId) => save(operationId, changes));
  }

  return (
    <Card title="About you">
      <form className="settings__form" onSubmit={submit} onChange={reset} noValidate>
        <p className="settings__hint">
          All optional and private. A coach sees these only if you grant access to sensitive data.
        </p>
        <TextInput
          label="Birth year"
          inputMode="numeric"
          maxLength={4}
          value={birthYear}
          onChange={(event) => setBirthYear(event.target.value)}
          error={errors.get('birthYear')}
          hint="Helps a coach plan. It changes none of your numbers."
        />
        {unit === 'cm' ? (
          <TextInput
            label="Height (cm)"
            inputMode="decimal"
            value={height.cm}
            onChange={(event) => setHeight({ ...height, cm: event.target.value })}
            error={heightError}
            hint="Helps a coach plan. It changes none of your numbers."
          />
        ) : (
          <>
            <TextInput
              label="Height, feet"
              inputMode="numeric"
              value={height.feet}
              onChange={(event) => setHeight({ ...height, feet: event.target.value })}
              error={errors.get('height.feet') ?? (height.feet ? heightError : undefined)}
            />
            <TextInput
              label="Height, inches"
              inputMode="decimal"
              value={height.inches}
              onChange={(event) => setHeight({ ...height, inches: event.target.value })}
              error={errors.get('height.inches') ?? (height.feet ? undefined : heightError)}
              hint="Helps a coach plan. It changes none of your numbers."
            />
          </>
        )}
        <Choice<StrengthSex | ''>
          legend="Sex used for strength formulas"
          name="strength-sex"
          options={SEXES}
          value={strengthSex}
          onChange={setSex}
        />
        <p className="settings__hint">
          Not your gender. The strength score on Progress has two published formulas, and this picks one. Without it there is no score.
        </p>
        <Button type="submit" block disabled={state.status === 'saving'}>
          Save about you
        </Button>
        <SaveStatus state={state} shown={[...PERSONAL_PROFILE_FIELDS, 'height.value', 'height.feet', 'height.inches']} onReload={reload} />
      </form>
    </Card>
  );
}
