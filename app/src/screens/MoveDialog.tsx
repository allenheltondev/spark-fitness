import { addDays, LocalDateSchema, type LocalDate, type PlannedWorkout } from '@spark/domain';
import { Button, Dialog } from '@spark/ui';
import { useState } from 'react';
import { useCalendar } from '../data';
import { deviceToday, formatDate, shortDate } from '../dates';

const CHOICES = 28;

export interface MoveDialogProps {
  workout: PlannedWorkout;
  busy: boolean;
  onMove: (toDate: LocalDate) => void;
  onClose: () => void;
}

/** Picks a new date for one workout. Days that already hold one are marked, not blocked. */
export function MoveDialog({ workout, busy, onMove, onClose }: MoveDialogProps) {
  const around = deviceToday();
  // One day of slack each side, because the athlete's zone may differ from the device's.
  const { data } = useCalendar(addDays(around, -1), addDays(around, CHOICES + 1));
  const today = data?.today ?? around;
  const busyDays = new Set(
    data?.days.filter((day) => day.entries.some(({ status }) => status !== 'moved')).map((day) => day.date),
  );
  const [chosen, setChosen] = useState<LocalDate>();
  const dates = Array.from({ length: CHOICES }, (_, i) => addDays(today, i));

  return (
    <Dialog title={`Move ${workout.workout.name}`} onClose={onClose}>
      <p className="muted">Only this workout moves. The rest of the phase stays put.</p>
      <div className="picker" role="group" aria-label="New date">
        {dates.map((date) => (
          <button
            key={date}
            type="button"
            disabled={date === workout.date}
            aria-pressed={chosen === date}
            aria-label={`${shortDate(date)}${date === workout.date ? ', current date' : busyDays.has(date) ? ', has a workout' : ''}`}
            onClick={() => setChosen(date)}
          >
            <small>{formatDate(date, { weekday: 'short' })}</small>
            <span>{Number(date.slice(8))}</span>
            <small aria-hidden="true">{busyDays.has(date) ? '●' : formatDate(date, { month: 'short' })}</small>
          </button>
        ))}
      </div>
      <label className="field">
        Or a later date
        <input
          type="date"
          min={today}
          onChange={(event) => {
            const value = LocalDateSchema.safeParse(event.target.value);
            setChosen(value.success && value.data >= today && value.data !== workout.date ? value.data : undefined);
          }}
        />
      </label>
      <div className="row dialog__actions">
        <Button disabled={!chosen || busy} onClick={() => chosen && onMove(chosen)}>
          {chosen ? `Move to ${shortDate(chosen)}` : 'Pick a date'}
        </Button>
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </Dialog>
  );
}
