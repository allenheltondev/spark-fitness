import type { McpKey } from '@spark/domain';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, type ApiClient } from '../api';
import { McpKeysCard } from './McpKeysCard';

const YEAR = 365 * 86_400_000;
const keyOf = (id: string, over: Partial<McpKey> = {}): McpKey => ({
  id,
  label: `Key ${id}`,
  scopes: ['read'],
  createdAt: '2026-01-05T12:00:00.000Z',
  expiresAt: new Date(Date.now() + YEAR).toISOString(),
  lastUsedAt: null,
  ...over,
});
const SECRET = 'sparkmcp_synthetic.not-a-real-secret';

const fake = () => ({
  mcpUrl: 'https://spark.test/api/mcp',
  listMcpKeys: vi.fn<ApiClient['listMcpKeys']>().mockResolvedValue([]),
  createMcpKey: vi
    .fn<ApiClient['createMcpKey']>()
    .mockImplementation(({ payload }) => Promise.resolve({ key: SECRET, info: keyOf('new', { label: payload.label, scopes: payload.scopes }) })),
  revokeMcpKey: vi.fn<ApiClient['revokeMcpKey']>().mockResolvedValue(undefined),
});
let api: ReturnType<typeof fake>;
const copied = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  api = fake();
  copied.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText: copied } }, onLine: { get: () => online } }));
  online = true;
});
afterEach(() => vi.unstubAllGlobals());
let online = true;

const open = () => render(<McpKeysCard api={api as unknown as ApiClient} />);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const nameIt = (value: string) => fireEvent.change(screen.getByLabelText('Name'), { target: { value } });

describe('MCP keys', () => {
  it('creates a key with the chosen scopes and shows it once', async () => {
    open();
    await screen.findByText('No keys yet.');
    expect(screen.getByRole('checkbox', { name: 'Read training' })).toBeDisabled();
    nameIt('  Laptop ');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Change plans' }));
    fireEvent.change(screen.getByLabelText('Expires after'), { target: { value: '30' } });
    api.listMcpKeys.mockResolvedValue([keyOf('new', { label: 'Laptop' })]);
    press('Create key');

    const panel = await screen.findByRole('group', { name: 'Copy your new key now' });
    // It takes focus just after it appears.
    await vi.waitFor(() => expect(panel).toHaveFocus());
    expect(panel).toHaveTextContent('You won’t see this again');
    expect(api.createMcpKey.mock.calls[0]![0]).toMatchObject({ expectedRevision: 0, payload: { label: 'Laptop', scopes: ['read', 'plan'], days: 30 } });
    press('Copy key');
    expect(await within(panel).findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(copied).toHaveBeenCalledWith(SECRET);

    press('Done');
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'MCP keys' })).toHaveTextContent('Laptop');
    expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
  });

  it('sends nothing without a name, and retries a failed attempt as the same operation', async () => {
    open();
    await screen.findByText('No keys yet.');
    press('Create key');
    expect(await screen.findByText('Name the key, so you know which one to revoke')).toBeInTheDocument();
    expect(api.createMcpKey).not.toHaveBeenCalled();

    api.createMcpKey.mockRejectedValueOnce(new ApiError({ kind: 'network' }, 'offline'));
    nameIt('Laptop');
    press('Create key');
    await screen.findByRole('alert');
    api.createMcpKey.mockResolvedValueOnce({ key: null, info: keyOf('new', { label: 'Laptop' }) });
    press('Create key');
    expect(await screen.findByRole('group', { name: '“Laptop” has no usable key' })).toHaveTextContent('Revoke it below');
    const [first, second] = api.createMcpKey.mock.calls.map(([mutation]) => mutation.operationId);
    expect(second).toBe(first);
  });

  it('revokes after confirming, and keeps the key when that fails', async () => {
    api.listMcpKeys.mockResolvedValue([keyOf('a', { lastUsedAt: '2026-01-06T12:00:00.000Z' }), keyOf('b', { expiresAt: '2026-01-07T12:00:00.000Z' })]);
    open();
    const list = await screen.findByRole('list', { name: 'MCP keys' });
    await within(list).findByText('Key a');
    expect(list).toHaveTextContent(/Last used .*2026.*Never used.*Expired/);

    press('Revoke Key a');
    expect(api.revokeMcpKey).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Confirm revoke' })).toHaveFocus();
    api.revokeMcpKey.mockRejectedValueOnce(new ApiError({ kind: 'network' }, 'offline'));
    press('Confirm revoke');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not revoke');
    press('Confirm revoke');
    await vi.waitFor(() => expect(screen.queryByText('Key a')).not.toBeInTheDocument());
    expect(api.revokeMcpKey).toHaveBeenLastCalledWith('a');
    expect(screen.getByRole('heading', { name: 'Your keys' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Remove Key b' })).toBeInTheDocument();
  });

  it('explains the limit in place of the form, not counting expired keys', async () => {
    const live = ['1', '2', '3', '4'].map((id) => keyOf(id));
    api.listMcpKeys.mockResolvedValue([...live, keyOf('old', { expiresAt: '2026-01-07T12:00:00.000Z' })]);
    const { unmount } = open();
    await screen.findByText('Key old');
    expect(screen.getByRole('form', { name: 'Create a key' })).toBeInTheDocument();
    unmount();
    api.listMcpKeys.mockResolvedValue([...live, keyOf('5')]);
    open();
    expect(await screen.findByText(/You have 5 keys, the most you can hold/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Create a key' })).not.toBeInTheDocument();
  });

  it('waits quietly for a connection, then loads', async () => {
    online = false;
    open();
    expect(screen.getByText('You’re offline. Creating and revoking keys needs a connection.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
    expect(api.listMcpKeys).not.toHaveBeenCalled();
    online = true;
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('No keys yet.')).toBeInTheDocument();
  });

  it('puts the address in the setup, and never a key', async () => {
    open();
    await screen.findByText('No keys yet.');
    press('Copy address');
    expect(copied).toHaveBeenCalledWith('https://spark.test/api/mcp');
    fireEvent.click(screen.getByText('Setup for your assistant'));
    press('Copy setup');
    expect(JSON.parse(copied.mock.lastCall![0])).toEqual({
      mcpServers: { spark: { type: 'http', url: 'https://spark.test/api/mcp', headers: { Authorization: 'Bearer ${SPARK_MCP_KEY}' } } },
    });
    copied.mockRejectedValue(new Error('denied'));
    press('Copy address');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy');
  });

  it('derives the address from the API’s, deployed or local', () => {
    const urlFor = (baseUrl: string) => createApiClient({ baseUrl, getAccessToken: () => Promise.resolve('t') }).mcpUrl;
    expect(urlFor('/api')).toBe(`${window.location.origin}/api/mcp`);
    expect(urlFor('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787/mcp');
  });
});
