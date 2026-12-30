import type { Id } from '@spark/domain';
import type { ProgressPhase } from '../api';

export function PhaseSelect({
  label,
  phases,
  value,
  onChange,
  all,
}: {
  label: string;
  phases: readonly ProgressPhase[];
  value: Id | undefined;
  onChange: (phaseId: Id | undefined) => void;
  /** Label of the unfiltered choice, when there is one. */
  all?: string;
}) {
  return (
    <label className="field">
      {label}
      <select value={value ?? ''} onChange={(event) => onChange(event.target.value || undefined)}>
        {all && <option value="">{all}</option>}
        {phases.map((phase) => (
          <option key={phase.id} value={phase.id}>
            {phase.name}
            {phase.current && ' (current)'}
          </option>
        ))}
      </select>
    </label>
  );
}
