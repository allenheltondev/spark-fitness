import { SENSITIVE_PROFILE_FIELDS, type SensitiveProfileField } from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useState, type FormEvent } from 'react';
import { errorsOf, Field, SaveStatus } from './fields';
import { profileIssues } from './profileForms';
import type { ProfileCardProps } from './UnitsCard';
import { inputOf } from './useProfile';
import { useSave } from './useSave';

const LABELS: Record<SensitiveProfileField, string> = {
  goals: 'Goals',
  restrictions: 'Restrictions and limits',
  preferences: 'Preferences',
  background: 'Training background',
};

export function NotesCard({ profile, save, reload }: ProfileCardProps) {
  const [notes, setNotes] = useState(() => ({
    goals: profile?.goals ?? '',
    restrictions: profile?.restrictions ?? '',
    preferences: profile?.preferences ?? '',
    background: profile?.background ?? '',
  }));
  const { state, run, invalid, reset } = useSave();
  const errors = errorsOf(state);

  function submit(event: FormEvent) {
    event.preventDefault();
    // An emptied box clears the field.
    const changes = Object.fromEntries(
      SENSITIVE_PROFILE_FIELDS.map((field) => [field, notes[field].trim() || undefined]),
    ) as Partial<Record<SensitiveProfileField, string>>;
    const issues = profileIssues({ ...inputOf(profile), ...changes });
    if (issues.length > 0) return invalid(issues);
    void run(changes, (operationId) => save(operationId, changes));
  }

  return (
    <Card title="Goals and limits">
      <form className="settings__form" onSubmit={submit} onChange={reset} noValidate>
        <p className="settings__hint">Private. A coach sees these only if you grant access to sensitive data.</p>
        {SENSITIVE_PROFILE_FIELDS.map((field) => (
          <Field key={field} label={LABELS[field]} error={errors.get(field)}>
            {(props) => (
              <textarea
                {...props}
                rows={3}
                maxLength={1000}
                value={notes[field]}
                onChange={(event) => setNotes({ ...notes, [field]: event.target.value })}
              />
            )}
          </Field>
        ))}
        <Button type="submit" block disabled={state.status === 'saving'}>
          Save goals and limits
        </Button>
        <SaveStatus state={state} shown={SENSITIVE_PROFILE_FIELDS} onReload={reload} />
      </form>
    </Card>
  );
}
