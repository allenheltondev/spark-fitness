import { Button, Dialog } from '@spark/ui';
import { countChanges } from './SyncNotice';
import type { Entry } from './types';
import { targetOf } from './types';

/** Says exactly what would be lost. Escape and the first button keep everything. */
export function SignOutDialog({ unsent, onDecide }: { unsent: readonly Entry[]; onDecide: (leave: boolean) => void }) {
  // Several changes to one set end in its last version.
  const last = new Map(unsent.map((entry) => [`${entry.sessionId}/${targetOf(entry) ?? entry.operationId}`, entry.label]));
  return (
    <Dialog title="Not everything is sent" onClose={() => onDecide(false)}>
      <p>{countChanges(unsent.length)} only on this phone. Signing out deletes {unsent.length === 1 ? 'it' : 'them'} for good.</p>
      <ul className="unsent">
        {[...last].map(([key, label]) => (
          <li key={key}>{label}</li>
        ))}
      </ul>
      <Button block onClick={() => onDecide(false)}>
        Stay signed in
      </Button>
      <Button variant="secondary" block onClick={() => onDecide(true)}>
        Sign out and delete
      </Button>
    </Dialog>
  );
}
