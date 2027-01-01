import type { MusicMood } from '../musicSlot';

/** What is playing lives in memory only. None of this file is training data. */
export interface Track {
  title: string;
  artist: string;
  explicit: boolean;
  /** Where Spotify shows this track. */
  url: string;
  art: string | null;
}

export interface Playlist {
  id: string;
  name: string;
}

/** Spotify's ID of the playlist the athlete chose for each mood. Names are always asked for again. */
export type Picks = Readonly<Partial<Record<MusicMood, string>>>;

export type Command = 'play' | 'pause' | 'next';

export interface Playback {
  playing: boolean;
  /** Until this song is over. Only for asking again in time, never for anything on screen. */
  endsInMs?: number;
  /** ID of the playlist it plays from, if it is one. */
  playlist: string | null;
  /** Null while something other than a song plays, such as an ad or a podcast. */
  track: Track | null;
  /** What the active device accepts right now. */
  can: Record<Command, boolean>;
}

export type MusicProblem =
  /** Nothing is playing anywhere, so there is no player to control. */
  | 'no-device'
  | 'premium'
  /** This Spotify account is not on the prototype's list. */
  | 'no-access'
  /** Spotify ended the connection, or the athlete removed Spark there. */
  | 'expired'
  | 'restricted'
  | 'limited'
  | 'unavailable'
  /** The access token was renewed instead. A command is never sent twice. */
  | 'retry';

export class MusicError extends Error {
  constructor(
    readonly problem: MusicProblem,
    readonly retryAfterMs?: number,
  ) {
    super(problem);
  }
}

/** The one door to Spotify. It takes the athlete's subject and nothing else about training. */
export interface MusicPort {
  /** True once connected. False when the page is leaving for Spotify's consent screen. */
  connect(subject: string): Promise<boolean>;
  /** Finishes a connection that this same athlete began before the page left, or returns to one kept on this device. */
  resume(subject: string): Promise<'connected' | 'none' | 'denied' | 'failed'>;
  /** Forgets everything at once, here and on this device. Answers still on their way are discarded. */
  disconnect(): void;
  /** Null without an active device. */
  read(): Promise<Playback | null>;
  /** One request to the active device, never repeated. `play` can name a playlist, and otherwise resumes. */
  send(command: Command, playlist?: string): Promise<void>;
  /** The athlete's own list, up to a limit. */
  playlists(): Promise<Playlist[]>;
  readonly picks: Picks;
  /** Known at once. Settles when it is kept, if this device can keep it. */
  pick(mood: MusicMood, playlist: string | undefined): Promise<void>;
  /** Whether the athlete asked Spark to switch playlists by itself. Off until they do. Kept like a pick. */
  readonly auto: boolean;
  setAuto(auto: boolean): Promise<void>;
}

export const SPOTIFY_HOME = 'https://open.spotify.com';
export const playlistUrl = (id: string) => `${SPOTIFY_HOME}/playlist/${id}`;
