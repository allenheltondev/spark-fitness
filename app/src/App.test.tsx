import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { AuthProvider, createDevAuthClient, useBeforeSignOut, type AuthClient, type BeforeSignOut } from './auth';
import { TodayScreen } from './screens/TodayScreen';
import { useTrainingMode } from './training';

function TrainingProbe() {
  const [active, setActive] = useState(true);
  useTrainingMode(active);
  return <button onClick={() => setActive((on) => !on)}>toggle</button>;
}

function SignOutGuard({ handler }: { handler: BeforeSignOut }) {
  useBeforeSignOut(handler);
  return null;
}

interface RenderOptions {
  client?: AuthClient;
  beforeSignOut?: BeforeSignOut;
}

const renderAt = (
  path: string,
  { client = createDevAuthClient({ initial: 'aurora' }), beforeSignOut = () => {} }: RenderOptions = {},
) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider client={client}>
        <SignOutGuard handler={beforeSignOut} />
        <App>
          <Route path="/train" element={<TrainingProbe />} />
        </App>
      </AuthProvider>
    </MemoryRouter>,
  );

beforeEach(() => localStorage.clear());

const current = () =>
  screen
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent);

describe('shell', () => {
  it('marks exactly the active destination across all four', () => {
    renderAt('/');
    expect(current()).toEqual(['Today']);
    for (const name of ['Calendar', 'Progress', 'Settings', 'Today']) {
      fireEvent.click(screen.getByRole('link', { name }));
      expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument();
      expect(current()).toEqual([name]);
      expect(document.title).toBe(`${name} · Spark`);
      expect(screen.getByRole('main')).toHaveFocus();
    }
  });

  it('hides navigation only while training mode is active', () => {
    renderAt('/train');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('sends unknown paths to Today', () => {
    renderAt('/nope');
    expect(screen.getByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument();
  });

  it('shows the local date and an honest empty state', () => {
    render(<TodayScreen now={new Date(2030, 0, 7, 12)} />);
    expect(screen.getByText(/January 7/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'No workout yet' })).toBeInTheDocument();
  });
});

describe('signed out', () => {
  it('shows only sign-in, at any path', () => {
    renderAt('/progress', { client: createDevAuthClient() });
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(document.title).toBe('Sign in · Spark');
  });

  it('opens the requested screen after sign-in and returns to sign-in after sign-out', async () => {
    renderAt('/settings', { client: createDevAuthClient() });
    fireEvent.click(screen.getByRole('button', { name: 'Continue as Borealis' }));
    expect(await screen.findByText('Signed in as Borealis')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('runs sign-out handlers first and lets them keep the session', async () => {
    const handler = vi.fn<BeforeSignOut>().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'));
    renderAt('/settings', { beforeSignOut: handler });
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    fireEvent.click(signOut);
    await vi.waitFor(() => expect(signOut).toBeEnabled());
    expect(screen.getByText('Signed in as Aurora')).toBeInTheDocument();
    fireEvent.click(signOut);
    expect(await screen.findByRole('alert')).toHaveTextContent('still signed in');
    fireEvent.click(signOut);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(handler).toHaveBeenCalledTimes(3);
  });
});

describe('playground (development)', () => {
  it('reproduces a clip sequence from its seed', async () => {
    renderAt('/playground');
    const seed = await screen.findByRole('textbox', { name: 'Seed' });
    const sequence = () => screen.getByRole('list', { name: 'Clip sequence' }).textContent;
    const first = sequence();
    const others = ['b', 'c', 'd', 'e'].map((value) => {
      fireEvent.change(seed, { target: { value } });
      return sequence();
    });
    fireEvent.change(seed, { target: { value: 'spark' } });
    expect(sequence()).toBe(first);
    expect(others.some((other) => other !== first)).toBe(true);
  });
});
