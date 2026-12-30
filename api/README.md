# @spark/api

Identity, tenant-scoped storage, services and the HTTP adapter. `src/index.ts` exports everything the MCP adapter needs, so both transports run the same code.

| Path | Holds |
|---|---|
| `auth/` | `createAuthenticator`, the only place a request becomes a `Principal`; permissions; the local issuer for tests |
| `store/` | `TenantStore`, sort keys, and the DynamoDB and memory tables |
| `services/` | Transport-neutral operations. Take a `TenantStore`, throw `ServiceError` |
| `http/` | Router and route list |
| `handlers/http.ts` | Lambda entry point, configured from the environment |
| `dev/` | Local server and synthetic seed |

## Local server

~~~sh
npm run dev -w @spark/api -- --port 8787 --seed
curl -s -X POST localhost:8787/__dev/token -d '{"athlete":"aurora"}'   # or borealis, or any new name
~~~

This is the production router over a memory table. A throwaway key pair signs the tokens, and the real verifier checks them. It binds to 127.0.0.1 and refuses `NODE_ENV=production`. `--seed` loads the two fixture athletes, whose record IDs overlap. `POST /__dev/reset` restores that state; send `{"seed":false}` to start empty. Stopping the server discards data and tokens.

## Add a route

1. Write the operation in `services/` and export it from `index.ts`. Take a `TenantStore` and validated input.
2. Add an entry to `http/routes.ts`:

~~~ts
{
  method: 'PUT',
  path: '/sessions/{sessionId}',
  permissions: [PERMISSIONS.plan],
  handle: async ({ store, params, body, now }) => ({ body: await updateSession(store, params.sessionId!, body(UpdateSessionSchema), now) }),
}
~~~

`template.yaml` already forwards every path. `body(schema)` answers 422 with field paths, `page()` reads `limit`, `cursor` and `order`, and thrown `ServiceError`s become responses. A path parameter is unchecked text until a schema or a `keys.*` builder parses it; validate it so that a bad ID answers 422 instead of 500.

## Store rules

- **The partition comes from the principal.** No method accepts one, and `keys.*` rejects IDs containing `#`.
- **Revisions.** `put(record, expectedRevision)` stores `expectedRevision + 1`; 0 creates. A stale write throws `RevisionConflictError` with `currentRevision`. `append` is for immutable records, such as each revision of a set.
- **Operations.** Wrap each client mutation in `store.withIdempotency(operationId, payload, (tx) => …)`. Queued writes, the result and the operation record commit in one transaction. Put the action name and expected revision in `payload`. The callback may run again, so keep other side effects out. One operation writes at most 99 records, and DynamoDB limits an item to 400 KB, including the stored result.
- **Retention.** Operation records expire after 90 days. A later retry then fails on its stale revision.
- **Pages.** 1-100 items, 25 by default. A cursor holds only a position and a digest of the athlete and query. Another athlete's cursor answers 422.
- **History.** Set `history` on set results. The index is eventually consistent and lists every revision, so resolve effective results in `@spark/domain`.
- **Exports** include every record type automatically, except operation records.

## Responses

Errors are `{"error":{"code","message","requestId"}}`.

| Status | Code | Extra |
|---|---|---|
| 400, 413 | `invalid_json`, `body_too_large` (256 KB), `response_too_large` (5 MB) | |
| 401 | `unauthenticated` | The log has the reason; the caller does not |
| 403 | `forbidden` | |
| 404, 405 | `not_found`, `method_not_allowed` | |
| 409 | `revision_conflict` | `currentRevision` |
| 409 | `operation_conflict` | |
| 422 | `validation_failed` | `issues` |
| 503 | `auth_unavailable`, `busy` | Retry with the same `operationId` |

## Permissions

| Permission | Allows |
|---|---|
| `spark/read` | Plans, sessions, history, profile |
| `spark/plan` | Changes |
| `spark/sensitive` | Raw records and exports, which carry notes, mood, readiness and measurements |

Spark's own client sends ID tokens and holds all three. A delegated client sends access tokens and holds the Cognito scopes it was granted. The HTTP function trusts only Spark's client. The MCP adapter should list its own client with `kind: 'delegated'`.
