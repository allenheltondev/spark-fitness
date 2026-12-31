import { Button, Dialog } from '@spark/ui';
import { countChanges } from './SyncNotice';
import type { Entry } from './types';
import { targetOf } from './types';

/** Says exactly what would be lost. Escape and the first button keep everything. */
export function SignOutDialog({ unsent, unread, onDecide }: { unsent: readonly Entry[]; unread: boolean; onDecide: (leave: boolean) => void }) {
  // Several changes to one set end in its last version.
  const last = new Map(unsent.map((entry) => [`${entry.sessionId}/${targetOf(entry) ?? entry.operationId}`, entry.label]));
  return (
    <Dialog title={unsent.length > 0 ? 'Not everything is sent' : 'Earlier changes may be waiting'} onClose={() => onDecide(false)}>
      {unsent.length > 0 && (
        <>
          <p>{countChanges(unsent.length)} only on this phone. Signing out deletes {unsent.length === 1 ? 'it' : 'them'} for good.</p>
          <ul className="unsent">
            {[...last].map(([key, label]) => (
              <li key={key}>{label}</li>
            ))}
          </ul>
        </>
      )}
      {unread && (
        <p>Spark could not read what this phone saved earlier. If a workout from before was not sent, signing out deletes it for good. To check, stay signed in, close Spark and open it again.</p>
      )}
      <Button block onClick={() => onDecide(false)}>
        Stay signed in
      </Button>
      <Button variant="secondary" block onClick={() => onDecide(true)}>
        Sign out and delete
      </Button>
    </Dialog>
  );
}
