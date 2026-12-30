import { Screen } from '@spark/ui';
import { Brand } from './Brand';
import { EmptyState } from './EmptyState';

export function CalendarScreen() {
  return (
    <>
      <Brand />
      <Screen title="Calendar">
        <EmptyState
          spark={{ energy: 'chill', emotion: 'sleepy' }}
          title="Nothing scheduled"
          message="Planned and finished sessions will appear here by date."
        />
      </Screen>
    </>
  );
}
