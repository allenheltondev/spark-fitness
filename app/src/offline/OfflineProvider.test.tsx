import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { fakeApi, renderApp } from '../test/fakeApp';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const unreachable = () => Promise.reject(new ApiError({ kind: 'network' }, 'no'));
const databases = async () => (await indexedDB.databases()).map(({ name }) => name);

/** Aurora with one logged set that never reached the API. */
async function unsentSet() {
  const api = fakeApi({ startSession: vi.fn(unreachable), logSet: vi.fn(unreachable), saveExecution: vi.fn(unreachable), getProfile: vi.fn(unreachable) });
  renderApp(api);
  fireEvent.click(await screen.findByRole('button', { name: 'Start workout' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Nailed it' }));
  await screen.findByText('2 changes are not sent yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
  fireEvent.click(screen.getByRole('link', { name: 'Back to Today' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  return within(await screen.findByRole('dialog', { name: 'Not everything is sent' }));
}

describe('signing out with unsent changes', () => {
  it('names them, and staying keeps everything', async () => {
    const dialog = await unsentSet();
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringMatching(/^Start/), 'Back squat, set 1: 8 reps · 95 lb']);
    fireEvent.click(dialog.getByRole('button', { name: 'Stay signed in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await databases()).toHaveLength(1);
  });

  it('deletes them once the athlete chooses to', async () => {
    const dialog = await unsentSet();
    fireEvent.click(dialog.getByRole('button', { name: 'Sign out and delete' }));
    await screen.findByRole('button', { name: /Aurora/ });
    await vi.waitFor(async () => expect(await databases()).toEqual([]));
    await act(() => Promise.resolve());
    expect(localStorage.getItem('spark.accounts')).toBe('{}');
  });
});

describe('when this phone’s copy cannot be read', () => {
  it('says that earlier work may be waiting, and asks before signing out deletes it', async () => {
    const dialog = await unsentSet();
    fireEvent.click(dialog.getByRole('button', { name: 'Stay signed in' }));
    cleanup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new DOMException('broken', 'UnknownError');
    });
    renderApp(fakeApi({ getProfile: vi.fn(unreachable) }));
    expect(await screen.findByText(/could not read what this phone saved earlier/)).toBeInTheDocument();
    expect(screen.queryByText(/saved on this phone/i)).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('link', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    const asked = within(await screen.findByRole('dialog', { name: 'Earlier changes may be waiting' }));
    expect(await databases()).toHaveLength(1);
    fireEvent.click(asked.getByRole('button', { name: 'Stay signed in' }));
    expect(await databases()).toHaveLength(1);
  });
});

describe('changing accounts', () => {
  it('shows the next athlete nothing of a session that ended by itself, and keeps it for its owner', async () => {
    await unsentSet();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    cleanup();
    // The stored sign-in is gone, as after a revocation. Nobody was asked anything.
    localStorage.setItem('spark:dev-athlete', '');
    const api = fakeApi({ logSet: vi.fn(unreachable), startSession: vi.fn(unreachable) });
    renderApp(api);
    fireEvent.click(await screen.findByRole('button', { name: /Borealis/ }));
    await screen.findByRole('button', { name: 'Start workout' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/not sent yet|on this phone/)).not.toBeInTheDocument();
    expect(api.startSession).not.toHaveBeenCalled();
    expect(api.logSet).not.toHaveBeenCalled();
    cleanup();

    localStorage.setItem('spark:dev-athlete', 'aurora');
    renderApp(fakeApi({ startSession: vi.fn(unreachable) }));
    expect(await screen.findByText(/Welcome back/)).toBeInTheDocument();
  });
});
