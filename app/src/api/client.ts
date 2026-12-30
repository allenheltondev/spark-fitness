import {
  AthleteProfileSchema,
  ValidationIssueSchema,
  type AthleteProfile,
  type Id,
  type MutationEnvelope,
  type ValidationIssue,
} from '@spark/domain';

/** The server assigns the revision and timestamp. */
export type ProfileInput = Omit<AthleteProfile, 'revision' | 'updatedAt'>;

export interface Me {
  subject: string;
  permissions: string[];
  profile: AthleteProfile | null;
}

export type ApiFailure =
  /** No token, or the API refused it. */
  | { kind: 'unauthenticated' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  /** Reread, reconcile, then write with the current revision and a new operation ID. */
  | { kind: 'revision-conflict'; currentRevision: number }
  /** The operation ID was already used for something else. */
  | { kind: 'operation-conflict' }
  | { kind: 'invalid'; issues: ValidationIssue[] }
  /** No answer, so the write may have happened. Retry with the same operation ID. */
  | { kind: 'network' }
  /** Safe to retry with the same operation ID when `status` is 5xx or 429. */
  | { kind: 'server'; status: number };

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly failure: ApiFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
  fetch?: typeof fetch;
}

export type Mutation<T> = MutationEnvelope & { payload: T };

/** Create once per user action and keep it for every retry of that action. */
export const newOperationId = (): Id => crypto.randomUUID();

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient({ baseUrl, getAccessToken, fetch: send = (...args) => fetch(...args) }: ApiClientOptions) {
  /** `parse` checks a successful body. Add endpoint methods below rather than calling this from screens. */
  async function request<T>(
    method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    parse: (body: unknown) => T,
    body?: unknown,
  ): Promise<T> {
    const token = await getAccessToken();
    if (!token) throw new ApiError({ kind: 'unauthenticated' }, 'Sign in and try again');
    let response: Response;
    let text: string;
    try {
      response = await send(`${baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch {
      throw new ApiError({ kind: 'network' }, 'Could not reach Spark');
    }
    const parsed = parseJson(text);
    if (!response.ok) throw toApiError(response.status, parsed);
    return parse(parsed);
  }

  const mutate = <P, T>(method: 'PUT' | 'POST' | 'PATCH' | 'DELETE', path: string, mutation: Mutation<P>, parse: (body: unknown) => T) =>
    request(method, path, parse, mutation);

  return {
    request,
    mutate,
    getMe: () => request('GET', '/me', (body) => body as Me),
    getProfile: () => request('GET', '/profile', (body) => AthleteProfileSchema.parse(body)),
    putProfile: (mutation: Mutation<ProfileInput>) =>
      mutate('PUT', '/profile', mutation, (body) => AthleteProfileSchema.parse(body)),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toApiError(status: number, body: unknown): ApiError {
  // API Gateway answers some failures itself, with a different body. Fall back to the status alone.
  const error = ((body as { error?: unknown } | undefined)?.error ?? {}) as Record<string, unknown>;
  const message = typeof error.message === 'string' ? error.message : `Spark answered ${status}`;
  return new ApiError(toFailure(status, error), message);
}

function toFailure(status: number, { code, currentRevision, issues }: Record<string, unknown>): ApiFailure {
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403) return { kind: 'forbidden' };
  if (status === 404) return { kind: 'not-found' };
  if (status === 409 && code === 'revision_conflict' && typeof currentRevision === 'number') {
    return { kind: 'revision-conflict', currentRevision };
  }
  if (status === 409 && code === 'operation_conflict') return { kind: 'operation-conflict' };
  if (status === 422) {
    return { kind: 'invalid', issues: ValidationIssueSchema.array().catch([]).parse(issues) };
  }
  return { kind: 'server', status };
}
