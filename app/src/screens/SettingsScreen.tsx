import { lengthUnitOf, type AthleteProfile } from '@spark/domain';
import { Button, Card, Screen } from '@spark/ui';
import { useContext, useState, type ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useApi, type ApiClient } from '../api';
import { useAuth } from '../auth';
import { MusicContext } from '../musicSlot';
import { AboutCard } from '../settings/AboutCard';
import { AvailabilityCard } from '../settings/AvailabilityCard';
import { EquipmentCard } from '../settings/EquipmentCard';
import { MeasurementsCard } from '../settings/MeasurementsCard';
import { McpKeysCard } from '../settings/McpKeysCard';
import { NotesCard } from '../settings/NotesCard';
import { WEEKDAYS } from '../settings/profileForms';
import { UnitsCard } from '../settings/UnitsCard';
import { inputOf, useProfile, type SaveProfile } from '../settings/useProfile';
import '../settings/settings.css';
import { Brand } from './Brand';

interface ProfileProps {
  api: ApiClient;
  profile: AthleteProfile | null;
  save: SaveProfile;
  reload: () => void;
}

interface Section {
  id: string;
  /** Also the heading of the section's card. */
  title: string;
  /** One line under the title in the menu. Private details never show here. */
  summary: (profile: AthleteProfile | null) => string;
  render: (props: ProfileProps) => ReactNode;
}

const YOU: readonly Section[] = [
  {
    id: 'measurements',
    title: 'Body weight and measurements',
    summary: () => 'Add or correct an entry',
    render: ({ api, profile }) => <MeasurementsCard api={api} profile={profile} />,
  },
  {
    id: 'goals',
    title: 'Goals and limits',
    summary: () => 'What to aim for, and what to avoid',
    render: ({ api: _, ...props }) => <NotesCard {...props} />,
  },
  {
    id: 'about',
    title: 'About you',
    summary: () => 'Birth year, height, strength formula',
    // Starts again when the length unit changes, because its height boxes do.
    render: ({ api: _, ...props }) => <AboutCard key={lengthUnitOf(inputOf(props.profile))} {...props} />,
  },
];
const TRAINING: readonly Section[] = [
  {
    id: 'equipment',
    title: 'Equipment and increments',
    summary: (profile) => {
      const count = profile?.equipment?.length ?? 0;
      return count === 0 ? 'Nothing listed yet' : `${count} ${count === 1 ? 'item' : 'items'}`;
    },
    render: ({ api: _, ...props }) => <EquipmentCard {...props} />,
  },
  {
    id: 'availability',
    title: 'Availability',
    summary: (profile) => {
      const { days = [], sessionMinutes } = profile?.availability ?? {};
      const names = WEEKDAYS.filter(([day]) => days.some((chosen) => chosen.day === day)).map(([, name]) => name.slice(0, 3));
      return [names.join(', '), sessionMinutes && `${sessionMinutes} min`].filter(Boolean).join(' · ') || 'Not set';
    },
    render: ({ api: _, ...props }) => <AvailabilityCard {...props} />,
  },
  {
    id: 'units',
    title: 'Units and time zone',
    summary: (profile) => (profile ? `${profile.preferredUnit} · ${profile.timeZone}` : 'Not set'),
    render: ({ api: _, ...props }) => <UnitsCard {...props} />,
  },
];
const PROFILE_SECTIONS = [...YOU, ...TRAINING];
const KEYS = { id: 'keys', title: 'MCP keys', summary: 'Connect an AI assistant' };
const MUSIC = { id: 'music', title: 'Music', summary: 'Spotify' };

/**
 * A menu, and one screen for each section. Sections already opened stay mounted but hidden, so that going
 * back to the menu loses neither an unsaved edit nor a new key that was not copied yet.
 */
export function SettingsScreen() {
  const { section } = useParams();
  const api = useApi();
  const { state, save, reload } = useProfile(api);
  const music = useContext(MusicContext);
  const [opened, setOpened] = useState<readonly string[]>([]);
  if (section && !opened.includes(section)) setOpened([...opened, section]);

  const profileSection = PROFILE_SECTIONS.find(({ id }) => id === section);
  const title = profileSection?.title ?? [KEYS, MUSIC].find(({ id }) => id === section)?.title;
  const hasMusic = Boolean(import.meta.env.VITE_SPOTIFY_CLIENT_ID);
  if (section && (!title || (section === MUSIC.id && !hasMusic && !music))) return <Navigate to="/settings" replace />;

  const profile = state.status === 'ready' ? state.profile : null;
  const rows = (sections: readonly Section[]) =>
    sections.map(({ id, title, summary }) => (
      <Row key={id} id={id} title={title} summary={state.status === 'ready' ? summary(profile) : ''} />
    ));

  return (
    <>
      {section ? (
        <Link className="back" to="/settings">
          ← All settings
        </Link>
      ) : (
        <Brand />
      )}
      <Screen title={title ?? 'Settings'}>
        {api && state.status === 'loading' && (!section || profileSection) && <p role="status">Loading your settings…</p>}
        {api && state.status === 'failed' && (!section || profileSection) && (
          <Card title="Settings unavailable">
            <p>Your profile could not be loaded.</p>
            <Button variant="secondary" block onClick={reload}>
              Try again
            </Button>
          </Card>
        )}

        {!section && (
          <>
            {/* First, so that it is always clear whose private data this is. */}
            <Account />
            {api && (
              <>
                <Menu title="You">{rows(YOU)}</Menu>
                <Menu title="Training">{rows(TRAINING)}</Menu>
              </>
            )}
            {(api || music) && (
              <Menu title="Connections">
                {api && <Row {...KEYS} />}
                {music && <Row {...MUSIC} />}
              </Menu>
            )}
            {import.meta.env.DEV && (
              <Menu title="Developer">
                <Row id="/playground" title="Character playground" summary="" />
              </Menu>
            )}
          </>
        )}

        {api &&
          state.status === 'ready' &&
          PROFILE_SECTIONS.filter(({ id }) => opened.includes(id)).map(({ id, render }) => (
            <div key={`${id}-${state.generation}`} className="settings__section" hidden={id !== section}>
              {render({ api, profile, save, reload })}
            </div>
          ))}
        {api && opened.includes(KEYS.id) && (
          <div className="settings__section" hidden={section !== KEYS.id}>
            <McpKeysCard api={api} />
          </div>
        )}
        {section === MUSIC.id && (
          <div className="settings__section">
            {music?.settings ?? <p role="status">Loading music… If this stays, reload the page.</p>}
          </div>
        )}
      </Screen>
    </>
  );
}

function Menu({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card title={title} className="settings__menu">
      <ul>{children}</ul>
    </Card>
  );
}

function Row({ id, title, summary }: { id: string; title: string; summary: string }) {
  return (
    <li>
      <Link to={id.startsWith('/') ? id : `/settings/${id}`}>
        <span className="settings__row-text">
          <strong>{title}</strong>
          {summary && <span className="settings__hint">{summary}</span>}
        </span>
        <span aria-hidden="true">›</span>
      </Link>
    </li>
  );
}

function Account() {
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
    <section className="settings__account" aria-label="Account">
      <p>Signed in as {label}</p>
      <Button variant="secondary" disabled={state === 'busy'} onClick={() => void leave()}>
        Sign out
      </Button>
      {state === 'failed' && <p role="alert">Could not finish signing out. You are still signed in.</p>}
    </section>
  );
}
