import { Button, buttonClassName, Card, Screen } from '@spark/ui';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api';
import { useAuth } from '../auth';
import { Brand } from './Brand';

export function SettingsScreen() {
  return (
    <>
      <Brand />
      <Screen title="Settings">
        <AccountCard />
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

function AccountCard() {
  const { label, signOut } = useAuth();
  const profile = useProfileSummary();
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');

  async function leave() {
    setState('busy');
    try {
      await signOut();
      setState('idle');
    } catch {
      setState('failed');
    }
  }

  return (
    <Card title="Account">
      <p>Signed in as {label}</p>
      {profile && <p>{profile}</p>}
      <Button variant="secondary" block disabled={state === 'busy'} onClick={() => void leave()}>
        Sign out
      </Button>
      {state === 'failed' && <p role="alert">Could not finish signing out. You are still signed in.</p>}
    </Card>
  );
}

/** Undefined while loading or when this build has no API. */
function useProfileSummary(): string | undefined {
  const api = useApi();
  const [summary, setSummary] = useState<string>();
  useEffect(() => {
    let current = true;
    api?.getMe().then(
      ({ profile }) =>
        current && setSummary(profile ? `Time zone ${profile.timeZone}, weights in ${profile.preferredUnit}` : 'No profile yet'),
      () => current && setSummary('Your profile could not be loaded'),
    );
    return () => {
      current = false;
    };
  }, [api]);
  return summary;
}
