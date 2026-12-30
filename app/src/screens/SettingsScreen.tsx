import { buttonClassName, Card, Screen } from '@spark/ui';
import { Link } from 'react-router-dom';
import { Brand } from './Brand';

export function SettingsScreen() {
  return (
    <>
      <Brand />
      <Screen title="Settings">
        <Card title="No settings yet">
          <p>There is nothing to change in this build.</p>
        </Card>
        {import.meta.env.DEV && (
          <Card title="Developer">
            <Link className={buttonClassName({ variant: 'quiet', block: true })} to="/playground">
              Character playground
            </Link>
          </Card>
        )}
      </Screen>
    </>
  );
}
