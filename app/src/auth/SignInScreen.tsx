import { PASSWORD_REQUIREMENTS, validateEmail, validatePassword } from '@readysetcloud/ui/auth';
import { Spark } from '@spark/animations';
import { Button, Card } from '@spark/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { Brand } from '../screens/Brand';
import { useAuth } from './context';
import { DEV_ATHLETES } from './devClient';
import type { SignInInput } from './types';
import './signIn.css';

export function SignInScreen() {
  const { method, signIn } = useAuth();
  const [challenge, setChallenge] = useState<{ email: string; session: string }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = 'Sign in · Spark';
  }, []);

  async function submit(input: SignInInput) {
    setError(undefined);
    setBusy(true);
    try {
      const result = await signIn(input);
      if (result.status === 'new-password-required' && input.type === 'password') {
        setChallenge({ email: input.email, session: result.session });
      }
    } catch (cause) {
      // Browsers report an unreachable network as a TypeError with an unhelpful message.
      setError(
        cause instanceof Error && !(cause instanceof TypeError)
          ? cause.message
          : 'Could not reach sign-in. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sign-in">
      <Brand />
      <div className="sign-in__spark">
        <Spark energy="excited" emotion="happy" size="min(11rem, 50vw)" />
      </div>
      <h1>{challenge ? 'New password' : 'Sign in'}</h1>
      {method === 'unconfigured' && (
        <Card title="Sign-in unavailable">
          <p>This build has no sign-in settings.</p>
        </Card>
      )}
      {method === 'synthetic' && (
        <Card title="Development sign-in">
          <p>Both athletes are fictional.</p>
          {DEV_ATHLETES.map((athlete) => (
            <Button key={athlete} block disabled={busy} onClick={() => void submit({ type: 'synthetic', athlete })}>
              Continue as {athlete.charAt(0).toUpperCase() + athlete.slice(1)}
            </Button>
          ))}
        </Card>
      )}
      {method === 'password' && (
        <Card>
          {challenge ? (
            <NewPasswordForm
              busy={busy}
              onInvalid={setError}
              onSubmit={(newPassword) => void submit({ type: 'new-password', newPassword, ...challenge })}
            />
          ) : (
            <PasswordForm
              busy={busy}
              onInvalid={setError}
              onSubmit={(email, password) => void submit({ type: 'password', email, password })}
            />
          )}
        </Card>
      )}
      <p role="alert" className="sign-in__error">
        {error}
      </p>
    </div>
  );
}

interface FormProps {
  busy: boolean;
  onInvalid: (message: string) => void;
}

const field = (event: FormEvent<HTMLFormElement>, name: string) =>
  new FormData(event.currentTarget).get(name) as string;

function PasswordForm({ busy, onInvalid, onSubmit }: FormProps & { onSubmit: (email: string, password: string) => void }) {
  return (
    <form
      className="sign-in__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const email = field(event, 'email').trim();
        const password = field(event, 'password');
        const problem = validateEmail(email) ?? (password ? undefined : 'Enter your password.');
        if (problem) onInvalid(problem);
        else onSubmit(email, password);
      }}
    >
      <label className="field">
        Email
        <input name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} />
      </label>
      <label className="field">
        Password
        <input name="password" type="password" autoComplete="current-password" />
      </label>
      <Button type="submit" block disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}

function NewPasswordForm({ busy, onInvalid, onSubmit }: FormProps & { onSubmit: (newPassword: string) => void }) {
  return (
    <form
      className="sign-in__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const password = field(event, 'new-password');
        const problem = validatePassword(password);
        if (problem) onInvalid(problem);
        else onSubmit(password);
      }}
    >
      <p id="password-rules">Choose a new password. {PASSWORD_REQUIREMENTS.join('. ')}.</p>
      <label className="field">
        New password
        <input name="new-password" type="password" autoComplete="new-password" aria-describedby="password-rules" />
      </label>
      <Button type="submit" block disabled={busy}>
        {busy ? 'Saving…' : 'Save and sign in'}
      </Button>
    </form>
  );
}
