import { lengthUnitOf } from '@spark/domain';
import { Button, buttonClassName, Card, Screen } from '@spark/ui';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api';
import { useAuth } from '../auth';
import { MusicSettingsSlot } from '../musicSlot';
import { AboutCard } from '../settings/AboutCard';
import { AvailabilityCard } from '../settings/AvailabilityCard';
import { EquipmentCard } from '../settings/EquipmentCard';
import { MeasurementsCard } from '../settings/MeasurementsCard';
import { McpKeysCard } from '../settings/McpKeysCard';
import { NotesCard } from '../settings/NotesCard';
import { UnitsCard } from '../settings/UnitsCard';
import { useProfile, type ProfileState } from '../settings/useProfile';
import '../settings/settings.css';
import { Brand } from './Brand';

export function SettingsScreen() {
  const api = useApi();
  const { state, save, reload } = useProfile(api);
  return (
    <>
      <Brand />
      <Screen title="Settings">
        {/* First, so that it is always clear whose private data this is. */}
        <AccountCard summary={api ? summaryOf(state) : undefined} />
        {api && state.status === 'loading' && <p role="status">Loading your settings…</p>}
        {api && state.status === 'failed' && (
          <Card title="Settings unavailable">
            <p>Your profile could not be loaded.</p>
            <Button variant="secondary" block onClick={reload}>
              Try again
            </Button>
          </Card>
        )}
        {api && state.status === 'ready' && (
          <>
            <UnitsCard key={`units-${state.generation}`} profile={state.profile} save={save} reload={reload} />
            <EquipmentCard key={`equipment-${state.generation}`} profile={state.profile} save={save} reload={reload} />
            <AvailabilityCard key={`availability-${state.generation}`} profile={state.profile} save={save} reload={reload} />
            <NotesCard key={`notes-${state.generation}`} profile={state.profile} save={save} reload={reload} />
            {/* Starts again when the length unit changes, because its height boxes do. */}
            <AboutCard
              key={`about-${state.generation}-${state.profile && lengthUnitOf(state.profile)}`}
              profile={state.profile}
              save={save}
              reload={reload}
            />
            <MeasurementsCard api={api} profile={state.profile} />
          </>
        )}
        {api && state.status !== 'loading' && <McpKeysCard api={api} />}
        <MusicSettingsSlot />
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

function summaryOf(state: ProfileState): string | undefined {
  if (state.status !== 'ready') return state.status === 'failed' ? 'Your profile could not be loaded' : undefined;
  const { profile } = state;
  return profile ? `Time zone ${profile.timeZone}, weights in ${profile.preferredUnit}` : 'No profile yet';
}

function AccountCard({ summary }: { summary: string | undefined }) {
  const { label, signOut } = useAuth();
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
      {summary && <p>{summary}</p>}
      <Button variant="secondary" block disabled={state === 'busy'} onClick={() => void leave()}>
        Sign out
      </Button>
      {state === 'failed' && <p role="alert">Could not finish signing out. You are still signed in.</p>}
    </Card>
  );
}
