import type { CalendarDayStatus, CalendarEntry, LocalDate, SessionSummary } from '@spark/domain';
import { Button, buttonClassName, Card } from '@spark/ui';
import { Link } from 'react-router-dom';
import { describeError } from '../data';
import { relativeDay } from '../dates';

export const Loading = ({ label }: { label: string }) => (
  <p role="status" className="muted">
    {label}
  </p>
);

export function ErrorCard({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <Card title={title}>
      <p role="alert">{describeError(error)}</p>
      <Button variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </Card>
  );
}

/** Shown above data that could not be refreshed. */
export function StaleNotice({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error === undefined) return null;
  return (
    <div className="notice notice--warn" role="status">
      <p>Showing what was loaded earlier. {describeError(error)}</p>
      <Button variant="quiet" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function ActionError({ error }: { error: unknown }) {
  if (error === undefined) return null;
  return (
    <p className="notice notice--warn" role="alert">
      {describeError(error)}
    </p>
  );
}

export const STATUS_LABELS: Record<CalendarDayStatus, string> = {
  'in-progress': 'In progress',
  planned: 'Planned',
  finished: 'Done',
  missed: 'Missed',
  abandoned: 'Left unfinished',
  skipped: 'Skipped',
  moved: 'Moved away',
  rest: 'Rest',
  empty: 'No plan',
};

export const STATUS_MARKS: Record<CalendarDayStatus, string> = {
  'in-progress': '▶',
  planned: '●',
  finished: '✓',
  missed: '!',
  abandoned: '◐',
  skipped: '✕',
  moved: '→',
  rest: '',
  empty: '',
};

export function StatusBadge({ status }: { status: CalendarDayStatus }) {
  return (
    <span className={`status status--${status}`}>
      <span aria-hidden="true">{STATUS_MARKS[status]}</span> {STATUS_LABELS[status]}
    </span>
  );
}

export const workoutPath = ({ phaseId, occurrenceId }: { phaseId: string; occurrenceId: string }) =>
  `/calendar/workout/${encodeURIComponent(phaseId)}/${encodeURIComponent(occurrenceId)}`;

export const trainPath = (sessionId: string) => `/train/${encodeURIComponent(sessionId)}`;

/** A workout on a date, opening its full preview. */
export function EntryLink({ entry, today }: { entry: CalendarEntry; today?: LocalDate }) {
  return (
    <Link className="entry" to={workoutPath(entry)}>
      <span className="entry__name">{entry.workoutName}</span>
      <span className="entry__meta">
        {today && <span>{capitalize(relativeDay(entry.date, today))}</span>}
        <StatusBadge status={entry.status} />
        {entry.estimatedMinutes !== null && <span>{entry.estimatedMinutes} min</span>}
      </span>
    </Link>
  );
}

/** Wall-clock time from start to end, breaks included. */
export const sessionMinutes = ({ startedAt, endedAt }: { startedAt: string; endedAt?: SessionSummary['endedAt'] | undefined }) =>
  endedAt ? Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000) : undefined;

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const primaryLink = buttonClassName({ block: true });
