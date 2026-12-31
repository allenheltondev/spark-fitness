import { SCHEMA_VERSION, type AthleteProfile, type Id } from '@spark/domain';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, type ApiClient, type ProfileInput } from '../api';

export type ProfileState =
  | { status: 'loading' }
  | { status: 'failed' }
  /** `generation` changes on every reload, so that forms start again from the loaded values. */
  | { status: 'ready'; profile: AthleteProfile | null; generation: number };

export type SaveProfile = (operationId: Id, changes: Partial<ProfileInput>) => Promise<void>;

export function inputOf(profile: AthleteProfile | null): ProfileInput {
  if (!profile) {
    return { schemaVersion: SCHEMA_VERSION, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, preferredUnit: 'lb' };
  }
  const { revision: _, updatedAt: __, ...input } = profile;
  return input;
}

/** The profile all the settings forms share. Each saves only its own fields on top of the latest. */
export function useProfile(api: ApiClient | null) {
  const [state, setState] = useState<ProfileState>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let current = true;
    const loaded = (profile: AthleteProfile | null) =>
      current && setState({ status: 'ready', profile, generation });
    api?.getProfile().then(loaded, (error: unknown) => {
      if (error instanceof ApiError && error.failure.kind === 'not-found') loaded(null);
      else if (current) setState({ status: 'failed' });
    });
    return () => {
      current = false;
    };
  }, [api, generation]);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  const profile = state.status === 'ready' ? state.profile : null;

  const save: SaveProfile = async (operationId, changes) => {
    const payload = { ...inputOf(profile), ...changes };
    const saved = await api!.putProfile({ operationId, expectedRevision: profile?.revision ?? 0, payload });
    setState((latest) => (latest.status === 'ready' ? { ...latest, profile: saved } : latest));
  };

  return { state, save, reload };
}
