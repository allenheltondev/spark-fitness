import {
  DEFAULT_MCP_KEY_DAYS,
  isLiveMcpKey,
  MAX_LIVE_MCP_KEYS,
  McpKeyInputSchema,
  McpKeyScopeSchema,
  validateSchema,
  type CreatedMcpKey,
  type Instant,
  type McpKey,
  type McpKeyScope,
} from '@spark/domain';
import { Button, Card, VisuallyHidden } from '@spark/ui';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ApiClient } from '../api';
import { useOnline } from '../offline/context';
import { errorsOf, Field, SaveStatus, TextInput } from './fields';
import { useSave } from './useSave';

const SCOPES: Record<McpKeyScope, { name: string; detail: string }> = {
  read: { name: 'Read training', detail: 'Plans, sessions, history and progress. Every key can do this.' },
  plan: { name: 'Change plans', detail: 'Publish and edit upcoming training and your profile. It can never log a set.' },
  sensitive: { name: 'See private details', detail: 'Goals, limits, notes, mood, readiness and body weight.' },
};
const LIFETIMES = [
  [30, '30 days'],
  [DEFAULT_MCP_KEY_DAYS, '90 days'],
  [180, '180 days'],
  [365, '1 year'],
] as const;

const formatDate = (instant: Instant) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(instant));

/** The key stays in the environment, so this can be committed or shared. */
const clientConfig = (url: string) =>
  JSON.stringify(
    { mcpServers: { spark: { type: 'http', url, headers: { Authorization: 'Bearer ${SPARK_MCP_KEY}' } } } },
    undefined,
    2,
  );

/** Personal keys for AI assistants. Needs a connection: nothing here is cached or queued. */
export function McpKeysCard({ api }: { api: ApiClient }) {
  const [items, setItems] = useState<McpKey[]>();
  const [failed, setFailed] = useState(false);
  const [created, setCreated] = useState<CreatedMcpKey>();
  const online = useOnline();
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(
    () =>
      api.listMcpKeys().then(
        (keys) => {
          setItems(keys);
          setFailed(false);
        },
        () => setFailed(true),
      ),
    [api],
  );
  useEffect(() => {
    if (online) void load();
  }, [load, online]);

  const now = new Date();
  const full = (items ?? []).filter((key) => isLiveMcpKey(key, now)).length >= MAX_LIVE_MCP_KEYS;

  return (
    <Card title="MCP keys">
      <p className="settings__hint">
        Connect Claude or another AI assistant to your training. A key acts for you, so treat it like a password.
      </p>
      <h3>Server address</h3>
      <code className="settings__code">{api.mcpUrl}</code>
      <CopyButton label="Copy address" text={api.mcpUrl} />
      <details className="settings__details">
        <summary>Setup for your assistant</summary>
        <p>
          Save this as <code>.mcp.json</code>, or add it to your assistant’s MCP settings. Set the environment variable{' '}
          <code>SPARK_MCP_KEY</code> to your key.
        </p>
        <pre className="settings__code">{clientConfig(api.mcpUrl)}</pre>
        <CopyButton label="Copy setup" text={clientConfig(api.mcpUrl)} />
        <p className="settings__hint">
          Any assistant that can send the header “Authorization: Bearer”, then your key, works. There is no sign-in page.
        </p>
      </details>

      {created ? (
        <NewKey created={created} done={() => setCreated(undefined)} />
      ) : full ? (
        <p className="settings__hint">You have {MAX_LIVE_MCP_KEYS} keys, the most you can hold. Revoke one to create another.</p>
      ) : (
        <CreateForm
          api={api}
          online={online}
          onCreated={(result) => {
            setCreated(result);
            void load();
          }}
        />
      )}

      {/* Revoking removes the button that was used, so focus comes here. */}
      <h3 ref={heading} tabIndex={-1}>
        Your keys
      </h3>
      {!online && <p className="settings__hint">You’re offline. Creating and revoking keys needs a connection.</p>}
      {online && failed && (
        <div role="alert" className="settings__notice">
          <p>Could not load your keys.</p>
          <Button variant="secondary" block onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}
      {online && !items && !failed && <p role="status">Loading…</p>}
      {items?.length === 0 && <p className="settings__hint">No keys yet.</p>}
      <ul className="settings__history" aria-label="MCP keys">
        {items?.map((item) => (
          <KeyRow
            key={item.id}
            api={api}
            item={item}
            live={isLiveMcpKey(item, now)}
            online={online}
            revoked={() => {
              setItems((all) => all?.filter(({ id }) => id !== item.id));
              if (created?.info.id === item.id) setCreated(undefined);
              heading.current?.focus();
            }}
          />
        ))}
      </ul>
    </Card>
  );
}

function CopyButton({ label, text }: { label: string; text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  }
  return (
    <>
      <Button variant="quiet" block onClick={() => void copy()} onBlur={() => setState('idle')}>
        {state === 'copied' ? 'Copied' : label}
      </Button>
      <VisuallyHidden>
        <span role="status">{state === 'copied' ? 'Copied' : ''}</span>
      </VisuallyHidden>
      {state === 'failed' && (
        <p role="alert" className="settings__error">
          Could not copy. Tap the text to select it, then copy it.
        </p>
      )}
    </>
  );
}

/** Held only by this screen. Leaving it discards the key. */
function NewKey({ created: { key, info }, done }: { created: CreatedMcpKey; done: () => void }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => panel.current?.focus(), []);
  return (
    <div ref={panel} tabIndex={-1} role="group" aria-labelledby={id} className="settings__key">
      {key === null ? (
        <>
          <h3 id={id}>“{info.label}” has no usable key</h3>
          <p>It was created, but the connection dropped before the key reached you. Revoke it below and create another.</p>
        </>
      ) : (
        <>
          <h3 id={id}>Copy your new key now</h3>
          <p>You won’t see this again. If you lose it, revoke “{info.label}” and create another.</p>
          <code className="settings__code">{key}</code>
          <CopyButton label="Copy key" text={key} />
        </>
      )}
      <Button variant="secondary" block onClick={done}>
        Done
      </Button>
    </div>
  );
}

function CreateForm({ api, online, onCreated }: { api: ApiClient; online: boolean; onCreated: (created: CreatedMcpKey) => void }) {
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState<readonly McpKeyScope[]>(['read']);
  const [days, setDays] = useState<number>(DEFAULT_MCP_KEY_DAYS);
  const { state, run, invalid, reset } = useSave();
  const id = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!label.trim()) {
      const message = 'Name the key, so you know which one to revoke';
      return invalid([{ path: 'label', severity: 'error', code: 'too_small', message, remediation: message }]);
    }
    const checked = validateSchema(McpKeyInputSchema, { label, scopes, days });
    if (!checked.ok) return invalid(checked.issues);
    let created: CreatedMcpKey | undefined;
    await run(checked.value, async (operationId) => {
      created = await api.createMcpKey({ operationId, expectedRevision: 0, payload: checked.value });
    });
    if (created) onCreated(created);
  }

  return (
    <form className="settings__form" aria-label="Create a key" onSubmit={(event) => void submit(event)} onChange={reset} noValidate>
      <h3>Create a key</h3>
      <TextInput
        label="Name"
        maxLength={60}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        error={errorsOf(state).get('label')}
        hint="Which assistant or computer uses it"
      />
      <fieldset className="settings__scopes">
        <legend>What it may do</legend>
        {McpKeyScopeSchema.options.map((scope) => (
          <label key={scope} className="settings__check">
            <input
              type="checkbox"
              checked={scopes.includes(scope)}
              disabled={scope === 'read'}
              aria-labelledby={`${id}-${scope}`}
              aria-describedby={`${id}-${scope}-detail`}
              onChange={({ target }) => setScopes((all) => (target.checked ? [...all, scope] : all.filter((other) => other !== scope)))}
            />
            <span>
              <span id={`${id}-${scope}`}>{SCOPES[scope].name}</span>
              <span id={`${id}-${scope}-detail`} className="settings__hint">
                {SCOPES[scope].detail}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <Field label="Expires after">
        {(props) => (
          <select {...props} value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {LIFETIMES.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Button type="submit" block disabled={!online || state.status === 'saving'}>
        Create key
      </Button>
      <SaveStatus state={state} shown={['label']} onReload={reset} />
    </form>
  );
}

/** The button that was used is gone, so focus moves to its replacement. */
const focus = (node: HTMLElement | null) => node?.focus();

function KeyRow({
  api,
  item,
  live,
  online,
  revoked,
}: {
  api: ApiClient;
  item: McpKey;
  live: boolean;
  online: boolean;
  revoked: () => void;
}) {
  const [state, setState] = useState<'idle' | 'confirming' | 'busy' | 'failed'>('idle');
  const verb = live ? 'Revoke' : 'Remove';

  async function revoke() {
    setState('busy');
    try {
      await api.revokeMcpKey(item.id);
      revoked();
    } catch {
      setState('failed');
    }
  }

  return (
    <li>
      <p>
        <strong className="settings__label">{item.label}</strong>
      </p>
      <p>{item.scopes.map((scope) => SCOPES[scope].name).join(', ')}</p>
      <p className="settings__hint">
        Created {formatDate(item.createdAt)}
        <br />
        {item.lastUsedAt ? `Last used ${formatDate(item.lastUsedAt)}` : 'Never used'}
        <br />
        {live ? 'Expires' : 'Expired'} {formatDate(item.expiresAt)}
      </p>
      {state === 'idle' ? (
        <div className="settings__actions">
          <Button variant="quiet" aria-label={`${verb} ${item.label}`} disabled={!online} onClick={() => setState('confirming')}>
            {verb}
          </Button>
        </div>
      ) : (
        <>
          {live && <p>Anything that uses this key stops working at once.</p>}
          <div className="settings__actions">
            <Button variant="secondary" disabled={!online || state === 'busy'} onClick={() => void revoke()} ref={focus}>
              Confirm {verb.toLowerCase()}
            </Button>
            <Button variant="quiet" disabled={state === 'busy'} onClick={() => setState('idle')}>
              Keep
            </Button>
          </div>
        </>
      )}
      {state === 'failed' && (
        <p role="alert" className="settings__notice">
          Could not {verb.toLowerCase()} this key. Check your connection and try again.
        </p>
      )}
    </li>
  );
}
