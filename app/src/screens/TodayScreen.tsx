import { Screen } from '@spark/ui';
import { Brand } from './Brand';
import { EmptyState } from './EmptyState';

export function TodayScreen({ now = new Date() }: { now?: Date }) {
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <>
      <Brand />
      <Screen title="Today" eyebrow={date}>
        <EmptyState
          spark={{ energy: 'chill', emotion: 'happy' }}
          title="No workout yet"
          message="When a training plan is published, your next session shows up here in full."
        />
      </Screen>
    </>
  );
}
