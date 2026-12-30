import { Screen } from '@spark/ui';
import { Brand } from './Brand';
import { EmptyState } from './EmptyState';

export function ProgressScreen() {
  return (
    <>
      <Brand />
      <Screen title="Progress">
        <EmptyState
          spark={{ energy: 'excited', emotion: 'happy' }}
          title="No logged sets yet"
          message="Records and trends come from what you actually lift. Nothing is estimated until then."
        />
      </Screen>
    </>
  );
}
