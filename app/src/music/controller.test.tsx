import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MusicBoundary } from '../musicSlot';
import { MusicController } from './controller';
import { MusicPlayer } from './MusicPlayer';
import { createSimulatedMusic, INVENTED_TRACKS, type SimulatedMusic } from './simulated';
import { MusicError } from './types';

let music: SimulatedMusic;
let controller: MusicController;
let stop: () => void;
let online: boolean;

const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
const status = () => screen.getByRole('status').textContent;
const button = (name: string) => screen.getByRole('button', { name });
const click = async (name: string) => {
  fireEvent.click(button(name));
  await pass(0);
};
async function setOnline(value: boolean) {
  online = value;
  act(() => void window.dispatchEvent(new Event(value ? 'online' : 'offline')));
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  music = createSimulatedMusic();
  controller = new MusicController(music, 'sub-a');
  stop = controller.start();
});
afterEach(() => {
  cleanup();
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function show() {
  const view = render(
    <MemoryRouter>
      <MusicPlayer controller={controller} />
    </MemoryRouter>,
  );
  await act(() => controller.connect());
  await pass(0);
  return view;
}

describe('player', () => {
  it('shows art, song, artist and the way to Spotify, and sends one command per tap', async () => {
    const { container } = await show();
    const [first, second] = INVENTED_TRACKS;
    expect(screen.getByRole('link')).toHaveTextContent(`${first!.title} ${first!.artist} OPEN SPOTIFY`);
    expect(container.querySelector('.music__art')).toHaveAttribute('src', first!.art);
    expect(music.commands).toEqual([]);

    await click('Pause music');
    expect(button('Play music')).toBeEnabled();
    await click('Next track');
    await pass(1);
    expect(screen.getByRole('link')).toHaveTextContent(second!.title);
    expect(screen.getByRole('img', { name: 'Explicit' })).toBeInTheDocument();
    expect(music.commands).toEqual(['pause', 'next']);
    await pass(600);
    expect(music.commands).toEqual(['pause', 'next']);
  });

  it('shows the next song soon after the last one ends, not at the next poll', async () => {
    const playback = (await (await show(), music.read()))!;
    const read = vi.spyOn(music, 'read').mockResolvedValueOnce({ ...playback, endsInMs: 4_000 }).mockResolvedValue({ ...playback, track: INVENTED_TRACKS[1]! });
    await pass(15);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(5);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link')).toHaveTextContent(INVENTED_TRACKS[1]!.title);
    expect(music.commands).toEqual([]);
  });

  it('ignores more taps while one is on its way', async () => {
    await show();
    let done!: () => void;
    const send = vi.spyOn(music, 'send').mockImplementation(() => new Promise((resolve) => (done = resolve)));
    fireEvent.click(button('Next track'));
    fireEvent.click(button('Next track'));
    fireEvent.click(button('Pause music'));
    expect(send).toHaveBeenCalledTimes(1);
    done();
    await pass(0);
  });

  it('guides to a missing device, replays nothing, and works on the next tap', async () => {
    music.simulate('no-device');
    await show();
    expect(status()).toBe('Start music in Spotify, then tap again.');
    await click('Play music');
    expect(music.commands).toEqual(['play']);
    music.simulate('playing');
    await pass(15);
    expect(music.commands).toEqual(['play']);
    expect(status()).toBe('');
    await click('Pause music');
    expect(music.commands).toEqual(['play', 'pause']);
  });

  it('disables what the device refuses', async () => {
    music.simulate('restricted');
    await show();
    expect(button('Pause music')).toBeDisabled();
    expect(button('Next track')).toBeDisabled();
  });

  it.each([
    ['premium', 'Playback control needs Spotify Premium.'],
    ['podcast', 'Controls work with songs only.'],
  ] as const)('keeps only the link for %s', async (scenario, text) => {
    music.simulate(scenario);
    await show();
    expect(status()).toBe(text);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'OPEN SPOTIFY' })).toHaveAttribute('href', 'https://open.spotify.com');
  });

  it.each([
    ['expired', 'Spotify is disconnected.'],
    ['no-access', 'This Spotify account has no access to Spark’s music test. It is disconnected.'],
  ] as const)('disconnects when %s, and never leaves the page by itself', async (scenario, text) => {
    await show();
    music.simulate(scenario);
    await click('Next track');
    expect(status()).toBe(text);
    expect(music.connected).toBe(false);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Music settings' })).toHaveAttribute('href', '/settings/music');
  });

  it('asks nothing before Retry-After, then recovers', async () => {
    await show();
    const read = vi.spyOn(music, 'read');
    music.simulate('limited');
    await click('Next track');
    expect(status()).toContain('asked for a pause');
    expect(button('Next track')).toBeDisabled();
    music.simulate('playing');
    await pass(29);
    expect(read).not.toHaveBeenCalled();
    await pass(2);
    expect(button('Next track')).toBeEnabled();
    expect(music.commands).toEqual(['next']);
  });

  it('backs off while Spotify is down', async () => {
    await show();
    const read = vi.spyOn(music, 'read');
    music.simulate('unavailable');
    await pass(15);
    expect(status()).toBe('Spotify is not answering.');
    expect(screen.queryByText(INVENTED_TRACKS[0]!.title)).not.toBeInTheDocument();
    await pass(29);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(2);
    expect(read).toHaveBeenCalledTimes(2);
    await pass(60);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('drops what it showed when offline, and queues nothing', async () => {
    await show();
    await setOnline(false);
    expect(status()).toBe('Music controls need a connection.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(INVENTED_TRACKS[0]!.title)).not.toBeInTheDocument();
    await act(() => controller.press('next'));
    await setOnline(true);
    expect(button('Pause music')).toBeEnabled();
    expect(music.commands).toEqual([]);
  });

  it('asks Spotify only while a player is on screen', async () => {
    const { unmount } = await show();
    const read = vi.spyOn(music, 'read');
    unmount();
    await pass(300);
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps an answer from before a command from undoing it', async () => {
    await show();
    const stale = await music.read();
    let answer!: () => void;
    vi.spyOn(music, 'read').mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(stale))));
    await pass(15);
    await click('Pause music');
    answer();
    await pass(0);
    expect(button('Play music')).toBeInTheDocument();
  });
});

describe('a read that a tap overtakes', () => {
  /** Holds one call until the test answers it. */
  function defer<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
    return { promise, resolve, reject };
  }
  type Read = Awaited<ReturnType<SimulatedMusic['read']>>;

  /** A poll that is on its way, and the playback it would have answered with. */
  async function pendingRead() {
    await show();
    const before = await music.read();
    const read = defer<Read>();
    const spy = vi.spyOn(music, 'read').mockImplementationOnce(() => read.promise);
    await pass(15);
    expect(spy).toHaveBeenCalledTimes(1);
    return { before, read, spy };
  }
  const limited = () => new MusicError('limited', 60_000);

  it('keeps the wait a 429 asked for when the older read then succeeds', async () => {
    const { before, read, spy } = await pendingRead();
    vi.spyOn(music, 'send').mockRejectedValueOnce(limited());
    await click('Next track');
    expect(status()).toContain('asked for a pause');

    read.resolve(before);
    await pass(59);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(button('Next track')).toBeDisabled();
    await pass(2);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(button('Next track')).toBeEnabled();
  });

  it('keeps the wait a 429 asked for when the older read succeeds first', async () => {
    const { before, read, spy } = await pendingRead();
    const send = defer<void>();
    vi.spyOn(music, 'send').mockImplementationOnce(() => send.promise);
    await click('Next track');

    read.resolve(before);
    await pass(0);
    expect(button('Next track')).toHaveAttribute('aria-busy', 'true');
    send.reject(limited());
    await pass(59);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(status()).toContain('asked for a pause');
    await pass(2);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('keeps what a tap confirmed when the older read then fails', async () => {
    const { read } = await pendingRead();
    await click('Pause music');
    expect(button('Play music')).toBeEnabled();

    read.reject(new TypeError('Failed to fetch'));
    await pass(0);
    expect(button('Play music')).toBeEnabled();
    expect(screen.getByRole('link')).toHaveTextContent(INVENTED_TRACKS[0]!.title);
    expect(screen.queryByText('Spotify is not answering.')).not.toBeInTheDocument();
  });

  it('keeps a tap waiting when the older read fails first', async () => {
    const { read, spy } = await pendingRead();
    const send = defer<void>();
    const sent = vi.spyOn(music, 'send').mockImplementationOnce(() => send.promise);
    await click('Pause music');

    read.reject(new TypeError('Failed to fetch'));
    await pass(0);
    expect(button('Pause music')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('link')).toHaveTextContent(INVENTED_TRACKS[0]!.title);
    expect(screen.queryByText('Spotify is not answering.')).not.toBeInTheDocument();
    fireEvent.click(button('Pause music'));
    // No new read starts under the tap, however long it takes.
    await pass(30);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledTimes(1);

    send.resolve();
    await pass(0);
    expect(button('Play music')).toBeEnabled();
    await pass(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('starts no read under a tap that crosses the poll deadline', async () => {
    await show();
    const read = vi.spyOn(music, 'read').mockRejectedValue(new TypeError('Failed to fetch'));
    const send = defer<void>();
    vi.spyOn(music, 'send').mockImplementationOnce(() => send.promise);
    await act(() => vi.advanceTimersByTimeAsync(14_999));
    await click('Pause music');

    await pass(60);
    expect(read).not.toHaveBeenCalled();
    expect(button('Pause music')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Spotify is not answering.')).not.toBeInTheDocument();

    send.resolve();
    await pass(0);
    expect(button('Play music')).toBeEnabled();
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(read).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('still honours a 429 on the older read', async () => {
    const { read, spy } = await pendingRead();
    await click('Pause music');
    read.reject(limited());
    await pass(59);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(status()).toContain('asked for a pause');
    expect(button('Play music')).toBeDisabled();
    expect(screen.getByRole('link')).toHaveTextContent(INVENTED_TRACKS[0]!.title);
    await pass(2);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('holds a 429 on the older read until a waiting tap is answered, and after', async () => {
    const { read, spy } = await pendingRead();
    const send = defer<void>();
    vi.spyOn(music, 'send').mockImplementationOnce(() => send.promise);
    await click('Pause music');
    read.reject(limited());
    await pass(0);
    expect(button('Pause music')).toHaveAttribute('aria-busy', 'true');

    send.resolve();
    await pass(0);
    expect(button('Play music')).toBeDisabled();
    expect(status()).toContain('asked for a pause');
    await pass(58);
    expect(spy).toHaveBeenCalledTimes(1);
    await pass(3);
    expect(spy).toHaveBeenCalledTimes(2);
    // The held `send` never reached the simulated device, so the fresh read shows it still playing.
    expect(button('Pause music')).toBeEnabled();
    expect(screen.queryByText(/asked for a pause/)).not.toBeInTheDocument();
  });

  it('still disconnects when the older read says the connection ended', async () => {
    const { read } = await pendingRead();
    await click('Pause music');
    read.reject(new MusicError('expired'));
    await pass(0);
    expect(controller.getState()).toMatchObject({ status: 'disconnected', notice: 'expired' });
  });
});

describe('leaving', () => {
  it('forgets everything on stop, and discards what arrives later', async () => {
    await show();
    let answer!: () => void;
    const playback = await music.read();
    vi.spyOn(music, 'read').mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(playback))));
    await pass(15);
    stop();
    await pass(0);
    expect(music.connected).toBe(false);
    answer();
    await pass(60);
    expect(controller.getState()).toEqual({ status: 'disconnected' });
  });

  it('survives a stop and start in one go, as strict mode does', async () => {
    const resume = vi.spyOn(music, 'resume').mockResolvedValue('connected');
    const disconnect = vi.spyOn(music, 'disconnect');
    const again = new MusicController(music, 'sub-a');
    again.start()();
    const end = again.start();
    await pass(0);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();
    expect(again.getState().status).toBe('connected');
    end();
  });
});

it('takes only itself away when it fails to draw', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = (): never => {
    throw new Error('broken');
  };
  render(
    <>
      <MusicBoundary>
        <Broken />
      </MusicBoundary>
      <button>Nailed it</button>
    </>,
  );
  expect(button('Nailed it')).toBeEnabled();
});

it('shares no code with training, in either direction', () => {
  const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.*'], { eager: true, query: '?raw', import: 'default' });
  const imports = Object.entries(sources).map(([file, source]) => ({ file, from: [...source.matchAll(/(?:from |import\(|import )'([^']+)'/g)].map(([, name]) => name!) }));
  const music = imports.filter(({ file }) => file.startsWith('./'));
  expect(music.length).toBeGreaterThan(5);
  for (const { file, from } of music) {
    for (const name of from) expect(name, file).toMatch(/^(\.\/.*|\.\.\/musicSlot|@spark\/ui|idb|react|react-router-dom)$/);
  }
  const users = imports.filter(({ file, from }) => !file.startsWith('./') && from.some((name) => /(^|\/)music\//.test(name)));
  expect(users.map(({ file }) => file).sort()).toEqual(['../App.tsx', '../main.tsx', '../playground/MusicPreview.tsx']);
});
