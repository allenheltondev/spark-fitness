/** Everything here lives in memory only. None of it is training data. */
export interface Track {
  title: string;
  artist: string;
  explicit: boolean;
  /** Where Spotify shows this track. */
  url: string;
  art: string | null;
}

export type Command = 'play' | 'pause' | 'next';

export interface Playback {
  playing: boolean;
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
  /** Finishes a connection that this same athlete began before the page left. */
  resume(subject: string): Promise<'connected' | 'none' | 'denied' | 'failed'>;
  /** Forgets everything at once. Answers still on their way are discarded. */
  disconnect(): void;
  /** Null without an active device. */
  read(): Promise<Playback | null>;
  /** One request to the active device, never repeated. */
  send(command: Command): Promise<void>;
}

export const SPOTIFY_HOME = 'https://open.spotify.com';
