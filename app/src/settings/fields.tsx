import type { ValidationIssue } from '@spark/domain';
import { Button } from '@spark/ui';
import { useId, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import type { SaveState } from './useSave';

/** Field errors by path, without the `payload.` the server puts in front. */
export function errorsOf(state: SaveState): Map<string, string> {
  const issues = state.status === 'invalid' ? state.issues : [];
  return new Map(issues.map((issue) => [issue.path.replace(/^payload\./, ''), describe(issue)]));
}

function describe({ code, message, remediation }: ValidationIssue): string {
  if (code === 'invalid_type') return 'Enter a number';
  return remediation === message ? message : `${message}. ${remediation}`;
}

/** Empty is left out, so the schema reports it as missing. A decimal comma is accepted. */
export function toNumber(text: string): number | undefined {
  const value = text.trim().replace(',', '.');
  return value === '' ? undefined : Number(value);
}

interface FieldProps {
  label: string;
  error?: string | undefined;
  hint?: string;
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined }) => ReactNode;
}

export function Field({ label, error, hint, children }: FieldProps) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': Boolean(error), 'aria-describedby': describedBy || undefined })}
      {hint && (
        <span id={`${id}-hint`} className="settings__hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${id}-error`} className="settings__error">
          {error}
        </span>
      )}
    </div>
  );
}

export function TextInput({
  label,
  error,
  hint,
  ...input
}: Omit<FieldProps, 'children'> & ComponentPropsWithoutRef<'input'>) {
  return (
    <Field label={label} error={error} {...(hint && { hint })}>
      {(props) => <input type="text" autoComplete="off" {...input} {...props} />}
    </Field>
  );
}

export function Choice<T extends string>({
  legend,
  name,
  options,
  value,
  onChange,
}: {
  legend: string;
  name: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <fieldset className="settings__choice">
      <legend>{legend}</legend>
      {options.map(([option, label]) => (
        <label key={option}>
          <input type="radio" name={`${id}-${name}`} checked={value === option} onChange={() => onChange(option)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

/** What happened to the last save. `shown` names the paths already explained next to their fields. */
export function SaveStatus({
  state,
  shown = [],
  onReload,
}: {
  state: SaveState;
  shown?: readonly string[];
  onReload: () => void;
}) {
  if (state.status === 'conflict') {
    return (
      <div role="alert" className="settings__notice">
        <p>This changed somewhere else, so nothing was saved. Reloading replaces your unsaved edits with the latest.</p>
        <Button variant="secondary" block onClick={onReload}>
          Reload latest
        </Button>
      </div>
    );
  }
  const unplaced = [...errorsOf(state)].filter(([path]) => !shown.includes(path));
  return (
    <>
      <p role="status" className="settings__status">
        {state.status === 'saving' ? 'Saving…' : state.status === 'saved' ? state.message : ''}
      </p>
      {state.status === 'invalid' && (
        <div role="alert" className="settings__notice">
          <p>Not saved. Check the highlighted fields.</p>
          {unplaced.map(([path, message]) => (
            <p key={path}>{message}</p>
          ))}
        </div>
      )}
      {state.status === 'failed' && (
        <p role="alert" className="settings__notice">
          {state.message}
        </p>
      )}
    </>
  );
}
