import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MusicController } from './controller';
import { createSimulatedMusic, INVENTED_TRACKS, type SimulatedMusic } from './simulated';
import { MusicPlayer } from './MusicPlayer';
import { StartMusic } from './StartMusic';
import { MusicError } from './types';
import { WorkoutPlaylists } from './WorkoutPlaylists';

let music: SimulatedMusic;
let controller: MusicController;
let stop: () => void;
const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

beforeEach(async () => {
  vi.useFakeTimers();
  music = createSimulatedMusic();
  controller = new MusicController(music, 'sub-a');
  stop = controller.start();
  await controller.connect();
});
afterEach(() => {
  cleanup();
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function show(ui: ReactElement) {
  render(<MemoryRouter>{ui}</MemoryRouter>);
  await pass(0);
}

describe('choosing', () => {
  const select = (name: RegExp) => screen.getByRole('combobox', { name });

  it('keeps one playlist per mood, links to it, and plays nothing', async () => {
    await show(<WorkoutPlaylists controller={controller} />);
    fireEvent.change(select(/^Easy/), { target: { value: 'inventedDrift' } });
    expect(select(/^Easy/)).toHaveDisplayValue('Slow Lantern Drift');
    expect(screen.getByRole('link', { name: 'OPEN SPOTIFY at your Easy playlist' })).toHaveAttribute('href', 'https://open.spotify.com/playlist/inventedDrift');
    expect(music.picks).toEqual({ easy: 'inventedDrift' });
    fireEvent.change(select(/^Easy/), { target: { value: '' } });
    expect(music.picks).toEqual({});
    expect(music.commands).toEqual([]);
  });

  it('keeps a choice that the list does not show', async () => {
    controller.pick('all-out', 'elsewhere');
    await show(<WorkoutPlaylists controller={controller} />);
    expect(select(/^All out/)).toHaveDisplayValue('Your choice, not in this list');
  });

  it('says why there is no list, and tries again on a tap', async () => {
    vi.spyOn(music, 'playlists').mockRejectedValueOnce(new MusicError('unavailable'));
    await show(<WorkoutPlaylists controller={controller} />);
    expect(screen.getByRole('status')).toHaveTextContent('Spotify is not answering.');
    expect(select(/^Easy/)).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await pass(0);
    expect(select(/^Easy/)).toBeEnabled();
  });
});

describe('a playlist list that Spotify limits while the player watches', () => {
  it.each(['before', 'after'] as const)('asks nothing until the wait is over when a read succeeds %s the limit', async (order) => {
    await show(<MusicPlayer controller={controller} compact={false} />);
    const playback = await music.read();
    let answer!: () => void;
    const read = vi.spyOn(music, 'read').mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(playback))));
    vi.spyOn(music, 'playlists').mockRejectedValueOnce(new MusicError('limited', 60_000));
    // A poll is on its way when the list is asked for.
    await pass(15);
    expect(read).toHaveBeenCalledTimes(1);
    if (order === 'before') answer();
    await act(async () => void (await controller.playlists()));
    if (order === 'after') answer();
    await pass(59);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('asked for a pause');
    expect(screen.getByRole('button', { name: 'Next track' })).toBeDisabled();
    await pass(2);
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Next track' })).toBeEnabled();
  });
});

describe('before a workout', () => {
  const play = () => screen.getByRole('button', { name: 'Play Slow Lantern Drift' });

  it('starts the playlist for the mood on one tap, then shows what plays', async () => {
    controller.pick('easy', 'inventedDrift');
    await show(<StartMusic controller={controller} mood="easy" />);
    expect(music.commands).toEqual([]);
    fireEvent.click(play());
    await pass(1);
    expect(music.commands).toEqual(['play inventedDrift']);
    expect(screen.getByText(INVENTED_TRACKS[1]!.title)).toBeInTheDocument();
  });

  it.each(['no-device', 'premium', 'unavailable'] as const)('opens the playlist in Spotify instead when %s', async (scenario) => {
    controller.pick('easy', 'inventedDrift');
    music.simulate(scenario);
    await show(<StartMusic controller={controller} mood="easy" />);
    expect(screen.getByRole('link', { name: /^Open .* in Spotify$/ })).toHaveAttribute('href', 'https://open.spotify.com/playlist/inventedDrift');
    expect(screen.getByRole('status')).not.toBeEmptyDOMElement();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers the link when the device went away before the tap', async () => {
    controller.pick('easy', 'inventedDrift');
    await show(<StartMusic controller={controller} mood="easy" />);
    music.simulate('no-device');
    fireEvent.click(play());
    await pass(0);
    expect(screen.getByRole('link', { name: 'Open Slow Lantern Drift in Spotify' })).toBeInTheDocument();
  });

  it('works while music plays on a device that then refuses to resume', async () => {
    controller.pick('easy', 'inventedDrift');
    vi.spyOn(music, 'read').mockResolvedValue({ playing: true, playlist: null, track: null, can: { play: false, pause: true, next: true } });
    await show(<StartMusic controller={controller} mood="easy" />);
    expect(play()).toBeEnabled();
  });

  it('points to settings before the first choice, and is quiet about a mood left out', async () => {
    const read = vi.spyOn(music, 'read');
    await show(<StartMusic controller={controller} mood="easy" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/settings/music');
    act(() => controller.pick('all-out', 'inventedLoud'));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await pass(60);
    expect(read).not.toHaveBeenCalled();
  });

  it('is absent while disconnected', async () => {
    controller.pick('easy', 'inventedDrift');
    await show(<StartMusic controller={controller} mood="easy" />);
    act(() => controller.disconnect());
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('when the effort changes', () => {
  /** As in a rest, where the player is on screen too. */
  const rest = () => (
    <MusicPlayer controller={controller} next={{ key: 'change-1', mood: 'all-out', resting: true }} />
  );
  const offer = () => screen.queryByRole('button', { name: /^(Switch to|Play) (Loudest|Your)/ });
  beforeEach(() => controller.pick('all-out', 'inventedLoud'));

  it('switches on one tap, says so where the button was, and changes nothing before', async () => {
    await show(rest());
    await pass(60);
    expect(music.commands).toEqual([]);
    expect(offer()).toHaveAccessibleName('Switch to Loudest Imaginary Garage');
    expect(screen.getByText('All out sets next')).toBeInTheDocument();
    fireEvent.click(offer()!);
    await pass(0);
    expect(music.commands).toEqual(['play inventedLoud']);
    expect(offer()).not.toBeInTheDocument();
    expect(screen.getByText('Switched to Loudest Imaginary Garage.')).toHaveFocus();
  });

  it('does not come back while Spotify still answers with the old playlist', async () => {
    const old = await music.read();
    await show(rest());
    vi.spyOn(music, 'read').mockResolvedValue(old);
    fireEvent.click(offer()!);
    await pass(20);
    expect(offer()).not.toBeInTheDocument();
  });

  it('is not needed when that playlist is on, and is when it is paused', async () => {
    await controller.play('all-out');
    await show(rest());
    await pass(1);
    expect(offer()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pause music' }));
    await pass(0);
    expect(offer()).toHaveAccessibleName('Play Loudest Imaginary Garage');
  });

  it.each(['no-device', 'restricted', 'premium', 'unavailable', 'limited'] as const)('leaves %s to the player', async (scenario) => {
    music.simulate(scenario);
    await show(rest());
    expect(offer()).not.toBeInTheDocument();
  });

  it('offers nothing for a mood without a playlist, or while disconnected', async () => {
    await show(rest());
    act(() => controller.pick('all-out', undefined));
    expect(offer()).not.toBeInTheDocument();
    act(() => controller.pick('all-out', 'inventedLoud'));
    act(() => controller.disconnect());
    expect(offer()).not.toBeInTheDocument();
  });

  it('stays, with the reason, when the tap did not go through', async () => {
    await show(rest());
    vi.spyOn(music, 'send').mockRejectedValueOnce(new MusicError('restricted'));
    fireEvent.click(offer()!);
    await pass(0);
    expect(offer()).toBeInTheDocument();
    expect(screen.getByText('Spotify does not allow that right now.')).toBeInTheDocument();
  });

  it('asks for names once, only when an offer needs one, and does without', async () => {
    const list = vi.spyOn(music, 'playlists').mockRejectedValue(new MusicError('unavailable'));
    const { unmount } = render(<MemoryRouter><MusicPlayer controller={controller} /></MemoryRouter>);
    await pass(0);
    expect(list).not.toHaveBeenCalled();
    unmount();
    await show(rest());
    expect(offer()).toHaveAccessibleName('Switch to Your All out playlist');
    await pass(60);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('forgets the names with the connection', async () => {
    await show(rest());
    expect(controller.getNames()?.size).toBe(3);
    act(() => controller.disconnect());
    expect(controller.getNames()).toBeUndefined();
  });
});

describe('switching automatically', () => {
  const draw = (key = 'change-1', resting = true) => (
    <MemoryRouter>
      <MusicPlayer controller={controller} next={{ key, mood: 'all-out', resting }} />
    </MemoryRouter>
  );
  beforeEach(() => {
    controller.pick('all-out', 'inventedLoud');
    controller.setAuto(true);
  });

  it('is off until the athlete turns it on', async () => {
    controller.disconnect();
    await controller.connect();
    await show(<WorkoutPlaylists controller={controller} />);
    const box = screen.getByRole('checkbox', { name: 'Switch automatically' });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(music.auto).toBe(true);
    expect(music.commands).toEqual([]);
  });

  it('switches once, says so, and leaves the focus alone', async () => {
    render(draw());
    expect(screen.queryByRole('button', { name: /^Switch to/ })).not.toBeInTheDocument();
    await pass(0);
    expect(music.commands).toEqual(['play inventedLoud']);
    expect(screen.getByText('Switched to Loudest Imaginary Garage.')).not.toHaveFocus();
    await pass(60);
    expect(music.commands).toHaveLength(1);
  });

  it('does not undo what the athlete plays after it, when the same rest is drawn again', async () => {
    const { unmount } = render(draw());
    await pass(1);
    await act(async () => void (await controller.press('play', 'inventedSteady')));
    unmount();
    render(draw());
    await pass(30);
    expect(music.commands).toEqual(['play inventedLoud', 'play inventedSteady']);
    expect(screen.getByRole('button', { name: 'Switch to Loudest Imaginary Garage' })).toBeInTheDocument();
  });

  it('acts again on the next change', async () => {
    const { rerender } = render(draw());
    await pass(1);
    await act(async () => void (await controller.press('play', 'inventedSteady')));
    rerender(draw('change-2'));
    await pass(1);
    expect(music.commands).toEqual(['play inventedLoud', 'play inventedSteady', 'play inventedLoud']);
  });

  it('asks what is on first, and never starts music that was paused elsewhere', async () => {
    const { rerender } = render(<MemoryRouter><MusicPlayer controller={controller} /></MemoryRouter>);
    await pass(0);
    const on = (await music.read())!;
    vi.spyOn(music, 'read').mockResolvedValue({ ...on, playing: false });
    rerender(draw());
    await pass(30);
    expect(music.commands).toEqual([]);
    expect(screen.getByRole('button', { name: 'Play Loudest Imaginary Garage' })).toBeInTheDocument();
  });

  it.each([
    ['paused', true],
    ['paused', false],
    ['no device', true],
    ['a failure', true],
  ] as const)('leaves alone what the athlete starts after an answer of %s (resting: %s)', async (answer, resting) => {
    const on = { ...(await music.read())!, playlist: 'inventedSteady' };
    const read = vi.spyOn(music, 'read').mockResolvedValue(on);
    if (answer === 'a failure') read.mockRejectedValueOnce(new MusicError('unavailable'));
    else read.mockResolvedValueOnce(answer === 'paused' ? { ...on, playing: false } : null);
    render(draw('change-1', resting));
    await pass(0);
    await pass(60);
    expect(read.mock.calls.length).toBeGreaterThan(1);
    expect(music.commands).toEqual([]);
    if (resting) expect(screen.getByRole('button', { name: 'Switch to Loudest Imaginary Garage' })).toBeInTheDocument();
  });

  it.each([[false, []], [true, ['play inventedLoud']]] as const)('does not trust a poll that began before the change (still playing: %s)', async (playing, commands) => {
    const { rerender } = render(<MemoryRouter><MusicPlayer controller={controller} /></MemoryRouter>);
    await pass(0);
    const on = (await music.read())!;
    let answer!: () => void;
    const read = vi.spyOn(music, 'read').mockResolvedValue({ ...on, playing }).mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(on))));
    await pass(15);
    expect(read).toHaveBeenCalledTimes(1);
    rerender(draw());
    await pass(1);
    answer();
    await pass(0);
    expect(read.mock.calls.length).toBeGreaterThan(1);
    await pass(1);
    expect(music.commands).toEqual(commands);
  });

  it('sends once when the rest is drawn again while the command is on its way', async () => {
    const old = (await music.read())!;
    vi.spyOn(music, 'read').mockResolvedValue(old);
    let sent!: () => void;
    const send = vi.spyOn(music, 'send').mockImplementation(() => new Promise((resolve) => (sent = resolve)));
    const { unmount } = render(draw());
    await pass(0);
    expect(send).toHaveBeenCalledTimes(1);
    unmount();
    render(draw());
    await pass(0);
    // Nothing to tap while Spark is already doing it.
    expect(screen.queryByRole('button', { name: /^Switch to/ })).not.toBeInTheDocument();
    sent();
    // Spotify still answers with the old playlist, at the settle read and after it.
    await pass(1);
    await pass(30);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is too late once the first answer had to wait', async () => {
    music.simulate('limited');
    const { rerender } = render(<MemoryRouter><MusicPlayer controller={controller} /></MemoryRouter>);
    await pass(0);
    music.simulate('playing');
    rerender(draw());
    await pass(60);
    expect(music.commands).toEqual([]);
    expect(screen.getByRole('button', { name: 'Switch to Your All out playlist' })).toBeInTheDocument();
  });

  it('sends nothing when that playlist is on, none was chosen, or it is off', async () => {
    await controller.play('all-out');
    const { rerender } = render(draw());
    await pass(2);
    expect(music.commands).toHaveLength(1);
    await act(async () => void (await controller.press('play', 'inventedSteady')));
    act(() => controller.pick('all-out', undefined));
    rerender(draw('change-2'));
    await pass(2);
    act(() => controller.pick('all-out', 'inventedLoud'));
    act(() => controller.setAuto(false));
    rerender(draw('change-3'));
    await pass(30);
    expect(music.commands).toHaveLength(2);
  });

  it('tries once, then leaves the offer and the reason', async () => {
    const send = vi.spyOn(music, 'send').mockRejectedValue(new MusicError('restricted'));
    render(draw());
    await pass(0);
    expect(screen.getByRole('button', { name: 'Switch to Loudest Imaginary Garage' })).toBeInTheDocument();
    expect(screen.getByText('Spotify does not allow that right now.')).toBeInTheDocument();
    await pass(60);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gives up when the rest is over before Spotify answers', async () => {
    const on = await music.read();
    let answer!: () => void;
    vi.spyOn(music, 'read').mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(on))));
    const { rerender } = render(draw());
    await pass(0);
    rerender(<MemoryRouter><MusicPlayer controller={controller} /></MemoryRouter>);
    answer();
    await pass(30);
    expect(music.commands).toEqual([]);
  });

  it('switches without a rest too, where it offers and says nothing', async () => {
    render(draw('change-1', false));
    await pass(1);
    expect(music.commands).toEqual(['play inventedLoud']);
    expect(screen.queryByText(/Loudest/)).not.toBeInTheDocument();
    act(() => controller.setAuto(false));
    cleanup();
    await controller.press('play', 'inventedSteady');
    render(draw('change-2', false));
    await pass(1);
    expect(screen.queryByRole('button', { name: /^Switch to/ })).not.toBeInTheDocument();
  });
});
