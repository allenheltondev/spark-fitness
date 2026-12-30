import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider';
import { useAuth } from './context';
import type { AuthClient } from './types';

const token = (sub: string) => `e30.${btoa(JSON.stringify({ sub }))}.signature`;

it('never hands out a token of another athlete than the one on screen', async () => {
  const snapshot = { status: 'signed-in', subject: 'aurora', label: 'Aurora' } as const;
  const getAccessToken = vi.fn(() => Promise.resolve(token('aurora')));
  const client = {
    method: 'synthetic',
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    getAccessToken,
  } as unknown as AuthClient;
  let auth!: ReturnType<typeof useAuth>;
  const Probe = () => {
    auth = useAuth();
    return null;
  };
  render(
    <AuthProvider client={client}>
      <Probe />
    </AuthProvider>,
  );
  expect(await auth.getAccessToken()).toBe(token('aurora'));
  // Another tab signed Borealis in, and this one has not noticed yet.
  getAccessToken.mockResolvedValue(token('borealis'));
  expect(await auth.getAccessToken()).toBeNull();
  getAccessToken.mockResolvedValue('not-a-token');
  expect(await auth.getAccessToken()).toBeNull();
});
