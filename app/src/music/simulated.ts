import { MusicError, SPOTIFY_HOME, type Command, type MusicPort, type Picks, type Playback, type Playlist, type Track } from './types';

const cover = (from: string, to: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${from}"/><circle cx="32" cy="38" r="17" fill="${to}"/><path d="M0 50h64v14H0z" fill="#0b0d28"/></svg>`,
  )}`;

/** Invented. No real track, artist or cover belongs in this repository. */
export const INVENTED_TRACKS: readonly Track[] = [
  { title: 'Paper Lantern Sprint', artist: 'The Made-Up Meteors', explicit: false, url: `${SPOTIFY_HOME}/`, art: cover('#3a4bd8', '#6ff2b4') },
  { title: 'Cardboard Thunder (Extended Garage Rehearsal)', artist: 'Placeholder Parade & Friends', explicit: true, url: `${SPOTIFY_HOME}/`, art: cover('#8a2b6b', '#ffb03a') },
  { title: 'Test Tone Tango', artist: 'Fixture Five', explicit: false, url: `${SPOTIFY_HOME}/`, art: cover('#1c6b5a', '#fff6e0') },
];

export const INVENTED_PLAYLISTS: readonly Playlist[] = [
  { id: 'inventedDrift', name: 'Slow Lantern Drift' },
  { id: 'inventedSteady', name: 'Steady Cardboard Hours' },
  { id: 'inventedLoud', name: 'Loudest Imaginary Garage' },
];

export const SCENARIOS = {
  playing: 'Playing',
  'no-device': 'No device',
  restricted: 'Restricted',
  podcast: 'Podcast',
  premium: 'No Premium',
  expired: 'Expired',
  'no-access': 'No access',
  limited: 'Rate limit',
  unavailable: 'Spotify down',
} as const;
export type Scenario = keyof typeof SCENARIOS;

export interface SimulatedMusic extends MusicPort {
  simulate(scenario: Scenario): void;
  /** Every command that reached the simulated player, in order. A playlist follows its `play`. */
  readonly commands: readonly string[];
  readonly connected: boolean;
}

/** A Spotify player without Spotify, for tests and the playground. It makes no request. */
export function createSimulatedMusic(): SimulatedMusic {
  const commands: string[] = [];
  let picks: Picks = {};
  let auto = false;
  let connected = false;
  let playing = true;
  let index = 0;
  let current: string | null = null;
  let scenario: Scenario = 'playing';

  function check() {
    if (!connected) throw new MusicError('expired');
    if (scenario === 'expired' || scenario === 'no-access') connected = false;
    if (scenario === 'limited') throw new MusicError('limited', 30_000);
    if (scenario === 'premium' || scenario === 'expired' || scenario === 'no-access' || scenario === 'unavailable') throw new MusicError(scenario);
  }

  return {
    simulate(next) {
      scenario = next;
    },
    commands,
    get connected() {
      return connected;
    },
    connect() {
      connected = true;
      return Promise.resolve(true);
    },
    resume: () => Promise.resolve('none'),
    disconnect() {
      connected = false;
      picks = {};
      auto = false;
    },
    // Async functions, so that a failure rejects as it would over the network.
    // eslint-disable-next-line @typescript-eslint/require-await
    async read(): Promise<Playback | null> {
      check();
      if (scenario === 'no-device') return null;
      const open = scenario !== 'restricted';
      return {
        playing,
        playlist: current,
        track: scenario === 'podcast' ? null : INVENTED_TRACKS[index % INVENTED_TRACKS.length]!,
        can: { play: open, pause: open, next: open },
      };
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async send(command: Command, playlist) {
      commands.push(playlist ? `${command} ${playlist}` : command);
      check();
      if (scenario === 'no-device' || scenario === 'restricted') throw new MusicError(scenario);
      if (command === 'next' || playlist) index += 1;
      if (playlist) current = playlist;
      playing = command !== 'pause';
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async playlists() {
      check();
      return [...INVENTED_PLAYLISTS];
    },
    get picks() {
      return picks;
    },
    pick(mood, playlist) {
      const { [mood]: _, ...others } = picks;
      picks = playlist ? { ...others, [mood]: playlist } : others;
      return Promise.resolve();
    },
    get auto() {
      return auto;
    },
    setAuto(next) {
      auto = next;
      return Promise.resolve();
    },
  };
}
