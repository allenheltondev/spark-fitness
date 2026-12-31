import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MusicBoundary } from '../musicSlot';
import { MusicController } from './controller';
import { MusicPlayer } from './MusicPlayer';
import { createSimulatedMusic, INVENTED_TRACKS, type SimulatedMusic } from './simulated';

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
    expect(screen.getByRole('link', { name: 'Music settings' })).toHaveAttribute('href', '/settings');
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
    for (const name of from) expect(name, file).toMatch(/^(\.\/.*|\.\.\/musicSlot|@spark\/ui|react|react-router-dom)$/);
  }
  const users = imports.filter(({ file, from }) => !file.startsWith('./') && from.some((name) => /(^|\/)music\//.test(name)));
  expect(users.map(({ file }) => file).sort()).toEqual(['../App.tsx', '../main.tsx', '../playground/MusicPreview.tsx']);
});
