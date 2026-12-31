import type { Id, SetResult } from '@spark/domain';
import { Button } from '@spark/ui';
import { useContext, useState } from 'react';
import { useAuth } from '../auth';
import { DataContext } from '../data/context';
import { describeResult } from '../session/format';
import { useEngine, useOffline, useOnline, useSyncStatus } from './context';
import './offline.css';
import { isSetChange, type Entry } from './types';

/** `2 changes are`, to go on from. */
export const countChanges = (count: number) => (count === 1 ? '1 change is' : `${count} changes are`);

const clock = (instant: string) => {
  const date = new Date(instant);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const today = date.toDateString() === new Date().toDateString();
  return today ? time : `${time} on ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
};

/**
 * Connection and unsent changes, on every screen. Never in the way: everything goes on underneath.
 * `sessionId` is the workout on screen, whose own data is up to date by definition.
 */
export function SyncNotice({ sessionId }: { sessionId?: Id }) {
  const { signInAgain } = useAuth();
  const offline = useOffline();
  const { phase, unsent, problems, moved, staleSince, stored, unread } = useSyncStatus();
  const online = useOnline();
  const cache = useContext(DataContext)?.cache;
  if (!offline) return null;
  const { engine, returning } = offline;
  const waiting = unsent - problems.length;
  const count = waiting > 0 && <p className="sync__count">{countChanges(waiting)} not sent yet.</p>;
  const stale = staleSince && !sessionId && <p className="sync__detail">Showing what was loaded at {clock(staleSince)}.</p>;
  const retry = () => {
    engine.retry();
    void cache?.invalidate();
  };

  return (
    <>
      {!stored && (
        <div className="notice notice--warn" role="status">
          <p>This phone is not saving changes. Keep Spark open until they are sent.</p>
          {unread && (
            <p>Spark could not read what this phone saved earlier, so changes from before may still be waiting here. Once these are sent, close Spark and open it again.</p>
          )}
        </div>
      )}
      {phase === 'sign-in' ? (
        <div className="notice notice--warn sync" role="status">
          <p>Your sign-in has expired. {waiting > 0 && 'Your changes stay on this phone until you are back.'}</p>
          {count}
          <Button variant="secondary" onClick={() => void signInAgain()}>
            Sign in again
          </Button>
        </div>
      ) : !online ? (
        <div className="sync sync--quiet" role="status">
          <p>{stored ? 'Offline — saved on this phone' : 'Offline'}</p>
          {count}
          {stale}
        </div>
      ) : phase === 'waiting' || staleSince ? (
        <div className="notice notice--warn notice--row sync" role="status">
          <div>
            <p>{phase === 'waiting' ? `${stored ? 'Saved on this phone. ' : ''}Waiting for a connection.` : 'Could not reach Spark.'}</p>
            {count}
            {stale}
          </div>
          <Button variant="quiet" onClick={retry}>
            Try now
          </Button>
        </div>
      ) : (
        returning &&
        waiting > 0 && (
          <div className="sync sync--quiet" role="status">
            <p>Welcome back. Sending what was saved on this phone.</p>
            {count}
          </div>
        )
      )}
      {sessionId && moved.includes(sessionId) && (
        <div className="notice notice--warn" role="alert">
          <p>This workout moved on from another device. You are at its latest set.</p>
          <Button variant="quiet" onClick={() => engine.dismissMoved(sessionId)}>
            OK
          </Button>
        </div>
      )}
      {problems.map((entry) => (
        <Problem key={entry.operationId} entry={entry} />
      ))}
    </>
  );
}

const describe = (result: SetResult | null | undefined) => (result ? describeResult(result) : 'not logged');

/** One change that waits for a decision. Other sets go on without it. */
function Problem({ entry }: { entry: Entry }) {
  const engine = useEngine()!;
  const [confirming, setConfirming] = useState(false);
  const { change, status, label, mine, theirs, reason, operationId } = entry;
  const name = isSetChange(change) ? label.slice(0, label.lastIndexOf(':')) : label;
  // Without its start the API takes nothing else, so all of it goes.
  const others = engine.entriesOf(entry.sessionId).length - 1;
  const discardsAll = change.kind === 'start' && others > 0;
  return (
    <div className="notice notice--warn" role="alert">
      {status === 'conflict' ? (
        <p>
          {name} was changed on another device, so yours was not saved. There: {describe(theirs)}. Yours: {describe(mine)}.
        </p>
      ) : confirming ? (
        <p>This deletes the workout recorded on this phone. Are you sure?</p>
      ) : (
        <p>
          {name} was not saved{isSetChange(change) && mine ? ` (${describe(mine)})` : ''}. {reason}
        </p>
      )}
      <div className="row">
        <Button variant="secondary" onClick={() => (confirming ? setConfirming(false) : engine.resolve(operationId, 'mine'))}>
          {confirming ? 'Keep it' : status === 'conflict' ? 'Use mine' : 'Try again'}
        </Button>
        <Button variant="quiet" onClick={() => (discardsAll && !confirming ? setConfirming(true) : engine.resolve(operationId, 'theirs'))}>
          {confirming ? 'Delete it' : status === 'conflict' ? 'Keep the other' : 'Discard'}
        </Button>
      </div>
    </div>
  );
}
