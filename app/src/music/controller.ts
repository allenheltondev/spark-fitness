import type { MusicMood } from '../musicSlot';
import { MusicError, type Playlist, type Command, type MusicPort, type MusicProblem, type Playback } from './types';

export type MusicNotice = MusicProblem | 'offline' | 'denied' | 'failed';

export type MusicState =
  | { status: 'disconnected' | 'connecting'; notice?: MusicNotice }
  | {
      status: 'connected';
      /** Undefined until Spotify has said. Null without an active device. */
      playback: Playback | null | undefined;
      notice?: MusicNotice;
      busy: boolean;
    };

const POLL_MS = 15_000;
const MAX_POLL_MS = 60_000;
/** After a song should be over, and the least between two reads because of it. */
const SONG_END_MS = 1_500;
/** Spotify needs a moment before its answer shows what a command did. */
const SETTLE_MS = 1_000;
/** Why a tap did nothing stays readable, although a read follows at once. */
const NOTICE_MS = 6_000;

/**
 * One athlete's music while they are signed in. It knows nothing about the workout: commands come
 * only from `press`, which only a button calls. Reads run only while a player is on screen.
 */
export class MusicController {
  private state: MusicState = { status: 'disconnected' };
  private readonly listeners = new Set<() => void>();
  /** Playlist names by ID, in memory only and gone with the connection. */
  private names: ReadonlyMap<string, string> | undefined;
  private namesAsked = false;
  private watchers = 0;
  private running = false;
  /** Goes up with every start, stop, connection and disconnection. Older answers are dropped. */
  private era = 0;
  /** Goes up with every command, so that a read begun before one cannot undo what it shows. */
  private version = 0;
  private reading = false;
  private dueAt = 0;
  private delay = POLL_MS;
  private limitedUntil = 0;
  private keepNoticeUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly port: MusicPort,
    private readonly subject: string,
  ) {}

  getState = (): MusicState => this.state;
  getPicks = () => this.port.picks;
  getNames = () => this.names;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Returns the stop function, which forgets the connection. */
  start = () => {
    this.running = true;
    const era = ++this.era;
    window.addEventListener('online', this.onConnection);
    window.addEventListener('offline', this.onConnection);
    document.addEventListener('visibilitychange', this.schedule);
    // Later, because React's strict mode stops and starts once before anything else happens.
    queueMicrotask(() => {
      if (era === this.era) void this.resume(era);
    });
    return () => {
      this.running = false;
      this.era += 1;
      this.names = undefined;
      this.namesAsked = false;
      clearTimeout(this.timer);
      window.removeEventListener('online', this.onConnection);
      window.removeEventListener('offline', this.onConnection);
      document.removeEventListener('visibilitychange', this.schedule);
      this.state = { status: 'disconnected' };
      queueMicrotask(() => {
        if (!this.running) this.port.disconnect();
      });
    };
  };

  /** Keeps what is playing up to date while a player is on screen. */
  watch = () => {
    this.watchers += 1;
    this.schedule();
    return () => {
      this.watchers -= 1;
      this.schedule();
    };
  };

  connect = async () => {
    if (!navigator.onLine) return this.set({ status: 'disconnected', notice: 'offline' });
    const era = ++this.era;
    this.set({ status: 'connecting' });
    try {
      if ((await this.port.connect(this.subject)) && era === this.era) this.connected();
    } catch {
      if (era === this.era) this.set({ status: 'disconnected', notice: 'failed' });
    }
  };

  disconnect = () => this.drop();

  pick = (mood: MusicMood, playlist: string | undefined) => {
    void this.port.pick(mood, playlist);
    this.notify();
  };

  /** Starts the playlist chosen for a mood. False when nothing started. */
  play = (mood: MusicMood): Promise<boolean> => {
    const playlist = this.port.picks[mood];
    return playlist ? this.press('play', playlist) : Promise.resolve(false);
  };

  /** One try per connection. A name is a nicety, and every request counts against a shared quota. */
  askNames = () => {
    if (this.names || this.namesAsked || !navigator.onLine || this.limited()) return;
    this.namesAsked = true;
    void this.playlists();
  };

  /** The athlete's playlists, or why they cannot be shown. */
  playlists = async (): Promise<Playlist[] | MusicNotice> => {
    if (!navigator.onLine) return 'offline';
    if (this.limited()) return 'limited';
    const { era } = this;
    try {
      const playlists = await this.port.playlists();
      if (era === this.era) {
        this.names = new Map(playlists.map(({ id, name }) => [id, name]));
        this.notify();
      }
      return playlists;
    } catch (error) {
      const problem = error instanceof MusicError ? error.problem : 'unavailable';
      if (era === this.era) this.failStale(error);
      return problem;
    }
  };

  press = async (command: Command, playlist?: string): Promise<boolean> => {
    const { state } = this;
    if (state.status !== 'connected' || state.busy || !navigator.onLine || this.limited()) return false;
    const era = this.era;
    this.version += 1;
    // A read that is already due would start under this command and could end it early.
    clearTimeout(this.timer);
    this.set({ ...state, busy: true });
    try {
      await this.port.send(command, playlist);
      if (era !== this.era || this.state.status !== 'connected') return false;
      const { playback } = this.state;
      // A wait that an older read was given still holds, so the controls stay closed for it.
      this.set({ status: 'connected', playback: playback && { ...playback, playing: command !== 'pause', ...(playlist && { playlist }) }, busy: false, ...(this.limited() && { notice: 'limited' as const }) });
      return true;
    } catch (error) {
      if (era !== this.era) return false;
      this.keepNoticeUntil = Date.now() + NOTICE_MS;
      this.fail(error);
      return false;
    } finally {
      if (era === this.era) {
        this.version += 1;
        this.readIn(SETTLE_MS);
      }
    }
  };

  private async resume(era: number) {
    const outcome = await this.port.resume(this.subject);
    if (era !== this.era || outcome === 'none') return;
    if (outcome === 'connected') this.connected();
    else this.set({ status: 'disconnected', notice: outcome });
  }

  private connected() {
    this.set({ status: 'connected', playback: undefined, busy: false, ...(!navigator.onLine && { notice: 'offline' as const }) });
    this.delay = POLL_MS;
    this.readIn(0);
  }

  private drop(notice?: MusicNotice) {
    this.era += 1;
    this.names = undefined;
    this.namesAsked = false;
    this.reading = false;
    this.limitedUntil = 0;
    clearTimeout(this.timer);
    this.port.disconnect();
    this.set({ status: 'disconnected', ...(notice && { notice }) });
  }

  /** A device that is back answers its own notice. The others need time to be read. */
  private kept() {
    const { notice } = this.state;
    return Date.now() < this.keepNoticeUntil && notice !== 'no-device' ? notice : undefined;
  }

  private limited = () => Date.now() < this.limitedUntil;

  private readIn(ms: number) {
    this.dueAt = Math.max(Date.now() + ms, this.limitedUntil);
    this.schedule();
  }

  private schedule = () => {
    clearTimeout(this.timer);
    const { state } = this;
    // A press reads again when it is answered, so no new read starts under it.
    if (state.status !== 'connected' || state.busy || state.notice === 'premium' || !this.watchers || !navigator.onLine || document.visibilityState === 'hidden') return;
    const wait = Math.max(this.dueAt, this.limitedUntil) - Date.now();
    if (wait <= 0) void this.read();
    // Through here again, so that whatever changed while waiting is checked.
    else this.timer = setTimeout(this.schedule, wait);
  };

  private async read() {
    if (this.reading) return;
    this.reading = true;
    const { era, version } = this;
    let songEnd = Infinity;
    try {
      const playback = await this.port.read();
      // An answer that a command has overtaken says nothing about now: it keeps the wait a 429 asked for.
      if (era !== this.era || version !== this.version) return;
      this.delay = POLL_MS;
      songEnd = (playback?.endsInMs ?? Infinity) + SONG_END_MS;
      if (navigator.onLine && this.state.status === 'connected') {
        // Another request may have been limited while this one was on its way.
        const notice = this.limited() ? 'limited' : playback === null ? 'no-device' : this.kept();
        this.set({ status: 'connected', playback, busy: this.state.busy, ...(notice && { notice }) });
      }
    } catch (error) {
      if (era !== this.era) return;
      if (version === this.version) {
        this.delay = Math.min(this.delay * 2, MAX_POLL_MS);
        this.fail(error);
      } else this.failStale(error);
    } finally {
      if (era === this.era) {
        this.reading = false;
        this.readIn(version === this.version ? Math.min(this.delay, songEnd) : SETTLE_MS);
      }
    }
  }

  /**
   * A read that a command has overtaken, or one that playback does not depend on. Its failure must not replace the playback the command confirmed
   * or end a command that is still waiting. A rate limit and a dead credential still hold.
   */
  private failStale(error: unknown) {
    const { problem, retryAfterMs = 0 } = error instanceof MusicError ? error : new MusicError('unavailable');
    if (problem === 'expired' || problem === 'no-access') return this.drop(problem);
    if (problem !== 'limited') return;
    this.limitedUntil = Math.max(this.limitedUntil, Date.now() + retryAfterMs);
    if (this.state.status === 'connected') this.set({ ...this.state, notice: 'limited' });
  }

  private fail(error: unknown) {
    const { problem, retryAfterMs = 0 } = error instanceof MusicError ? error : new MusicError('unavailable');
    if (problem === 'expired' || problem === 'no-access') return this.drop(problem);
    if (this.state.status !== 'connected' || !navigator.onLine) return;
    if (problem === 'limited') this.limitedUntil = Math.max(this.limitedUntil, Date.now() + retryAfterMs);
    const known = problem === 'restricted' || problem === 'retry' || problem === 'limited';
    this.set({ status: 'connected', playback: problem === 'no-device' ? null : known ? this.state.playback : undefined, notice: problem, busy: false });
  }

  private onConnection = () => {
    if (this.state.status !== 'connected') return;
    if (navigator.onLine) this.connected();
    else {
      this.version += 1;
      clearTimeout(this.timer);
      this.set({ status: 'connected', playback: undefined, notice: 'offline', busy: false });
    }
  };

  private set(state: MusicState) {
    this.state = state;
    this.notify();
  }

  private notify() {
    this.listeners.forEach((listener) => listener());
  }
}
