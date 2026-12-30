import { addDays, LocalDateSchema, type CalendarDay, type CalendarDayStatus, type LocalDate } from '@spark/domain';
import { Button, Card, Screen } from '@spark/ui';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCalendar, useDataSource } from '../data';
import { addMonths, deviceToday, formatDate, longDate, shortDate, startOfMonth, startOfWeek } from '../dates';
import { Brand } from './Brand';
import { EmptyState } from './EmptyState';
import {
  EntryLink,
  ErrorCard,
  Loading,
  StaleNotice,
  STATUS_LABELS,
  STATUS_MARKS,
  StatusBadge,
  workoutPath,
} from './parts';
import './screens.css';

type View = 'month' | 'week';

export function CalendarScreen() {
  const source = useDataSource();
  return (
    <>
      <Brand />
      <Screen title="Calendar">
        {source ? (
          <Plan />
        ) : (
          <EmptyState
            spark={{ energy: 'chill', emotion: 'sleepy' }}
            title="Nothing scheduled"
            message="Planned and finished sessions will appear here by date."
          />
        )}
      </Screen>
    </>
  );
}

function Plan() {
  const [params, setParams] = useSearchParams();
  const view: View = params.get('view') === 'week' ? 'week' : 'month';
  const selected = LocalDateSchema.catch(deviceToday()).parse(params.get('date'));
  const go = (date: LocalDate, next: View = view) =>
    setParams({ date, ...(next === 'week' && { view: next }) }, { replace: true });

  const from = view === 'week' ? startOfWeek(selected) : startOfWeek(startOfMonth(selected));
  const to =
    view === 'week' ? addDays(from, 6) : addDays(startOfWeek(addDays(addMonths(selected, 1), -1)), 6);
  const { data, error, refetch } = useCalendar(from, to);
  const step = (by: 1 | -1) => go(view === 'week' ? addDays(selected, 7 * by) : addMonths(selected, by));
  const title =
    view === 'week'
      ? `${shortDate(from)} – ${shortDate(to)}`
      : formatDate(selected, { month: 'long', year: 'numeric' });

  return (
    <>
      <div className="segmented" role="group" aria-label="Calendar view">
        {(['month', 'week'] as const).map((option) => (
          <Button key={option} variant="quiet" aria-pressed={view === option} onClick={() => go(selected, option)}>
            {option === 'month' ? 'Month' : 'Week'}
          </Button>
        ))}
      </div>
      <div className="pager-frame">
        <div className="pager">
          <Button variant="quiet" aria-label={`Previous ${view}`} onClick={() => step(-1)}>
            ‹
          </Button>
          <h2 aria-live="polite">{title}</h2>
          <Button variant="quiet" aria-label={`Next ${view}`} onClick={() => step(1)}>
            ›
          </Button>
      </div>
      </div>
      {!data ? (
        error !== undefined ? (
          <ErrorCard title="The calendar did not load" error={error} onRetry={refetch} />
        ) : (
          <Loading label="Loading calendar…" />
        )
      ) : (
        <>
          <StaleNotice error={error} onRetry={refetch} />
          {view === 'month' ? (
            <Month days={data.days} today={data.today} selected={selected} onSelect={go} />
          ) : (
            <Week days={data.days} today={data.today} />
          )}
        </>
      )}
    </>
  );
}

const dayLabel = (day: CalendarDay, today: LocalDate) =>
  [
    longDate(day.date),
    day.date === today && 'today',
    day.entries.length > 0
      ? day.entries.map((entry) => `${STATUS_LABELS[entry.status]}: ${entry.workoutName}`).join(', ')
      : day.status !== 'empty' && STATUS_LABELS[day.status],
  ]
    .filter(Boolean)
    .join(', ');

const LEGEND: CalendarDayStatus[] = ['planned', 'in-progress', 'finished', 'missed', 'skipped', 'moved', 'abandoned'];

function Month({
  days,
  today,
  selected,
  onSelect,
}: {
  days: CalendarDay[];
  today: LocalDate;
  selected: LocalDate;
  onSelect: (date: LocalDate) => void;
}) {
  const navigate = useNavigate();
  const chosen = days.find(({ date }) => date === selected);
  const open = (day: CalendarDay) => {
    onSelect(day.date);
    // One workout needs no second tap.
    const [only, ...more] = day.entries;
    if (only && more.length === 0) void navigate(workoutPath(only));
  };
  return (
    <>
      <div className="month">
        {days.slice(0, 7).map(({ date }) => (
          <span key={date} className="month__weekday" aria-hidden="true">
            {formatDate(date, { weekday: 'narrow' })}
          </span>
        ))}
        {days.map((day) => (
          <button
            key={day.date}
            type="button"
            className={day.date.slice(0, 7) === selected.slice(0, 7) ? 'day' : 'day day--outside'}
            aria-label={dayLabel(day, today)}
            aria-current={day.date === today ? 'date' : undefined}
            aria-pressed={day.date === selected}
            data-date={day.date}
            data-status={day.status}
            onClick={() => open(day)}
          >
            <span>{Number(day.date.slice(8))}</span>
            <span className={`status status--${day.status}`} aria-hidden="true">
              {STATUS_MARKS[day.status]}
            </span>
          </button>
        ))}
      </div>
      <p className="legend">
        {LEGEND.map((status) => (
          <StatusBadge key={status} status={status} />
        ))}
      </p>
      {chosen && (
        <Card title={longDate(chosen.date)}>
          <DayContents day={chosen} />
        </Card>
      )}
    </>
  );
}

function Week({ days, today }: { days: CalendarDay[]; today: LocalDate }) {
  return (
    <ol className="daylist">
      {days.map((day) => (
        <li key={day.date}>
          <h3>
            {formatDate(day.date, { weekday: 'long' })} {Number(day.date.slice(8))}
            {day.date === today && ' · Today'}
          </h3>
          <DayContents day={day} />
        </li>
      ))}
    </ol>
  );
}

function DayContents({ day }: { day: CalendarDay }) {
  // Training done on a date other than the planned one.
  const elsewhere = day.sessions.filter((session) => !day.entries.some((entry) => entry.session?.id === session.id));
  return (
    <>
      {day.entries.map((entry) => (
        <EntryLink key={`${entry.phaseId}:${entry.occurrenceId}`} entry={entry} />
      ))}
      {elsewhere.map((session) => (
        <p key={session.id}>Trained: {session.workoutName}</p>
      ))}
      {day.entries.length === 0 && elsewhere.length === 0 && (
        <p className="muted">
          {day.recoveryDay ? 'Recovery day' : day.status === 'empty' ? 'Nothing planned' : STATUS_LABELS.rest}
        </p>
      )}
    </>
  );
}

