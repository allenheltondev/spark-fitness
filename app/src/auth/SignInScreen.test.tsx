import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider';
import { SignInScreen } from './SignInScreen';
import { SIGNED_OUT, unconfiguredClient, type AuthClient } from './types';

const renderWith = (overrides: Partial<AuthClient>) =>
  render(
    <AuthProvider client={{ ...unconfiguredClient, getSnapshot: () => SIGNED_OUT, ...overrides }}>
      <SignInScreen />
    </AuthProvider>,
  );
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

it('checks the form, then completes a new-password challenge', async () => {
  const signIn = vi
    .fn<AuthClient['signIn']>()
    .mockResolvedValueOnce({ status: 'new-password-required', session: 's-1' })
    .mockResolvedValueOnce({ status: 'signed-in' });
  renderWith({ method: 'password', signIn });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Enter your email address.');
  expect(signIn).not.toHaveBeenCalled();

  fill('Email', 'aurora@example.com');
  fill('Password', 'temporary');
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'New password' })).toBeInTheDocument();
  fill('New password', 'short');
  fireEvent.click(screen.getByRole('button', { name: 'Save and sign in' }));
  expect(screen.getByRole('alert')).toHaveTextContent('requirements');
  fill('New password', 'Synthetic1');
  fireEvent.click(screen.getByRole('button', { name: 'Save and sign in' }));
  await vi.waitFor(() =>
    expect(signIn).toHaveBeenLastCalledWith({ type: 'new-password', email: 'aurora@example.com', newPassword: 'Synthetic1', session: 's-1' }),
  );
});

it('reports failures and lets the athlete try again', async () => {
  const signIn = vi.fn<AuthClient['signIn']>().mockRejectedValueOnce(new TypeError('Failed to fetch'));
  renderWith({ method: 'password', signIn });
  fill('Email', 'aurora@example.com');
  fill('Password', 'wrong');
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByText(/Check your connection/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
});

it('says so when the build has no sign-in settings', () => {
  renderWith({});
  expect(screen.getByRole('region', { name: 'Sign-in unavailable' })).toBeInTheDocument();
});
