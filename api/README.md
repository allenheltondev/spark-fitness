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

To serve `/mcp` beside these routes on the same data, run `npm run dev:all -w @spark/mcp -- --port 8787 --seed`.

This is the production router over a memory table. A throwaway key pair signs the tokens, and the real verifier checks them. It binds to 127.0.0.1 and refuses `NODE_ENV=production`. `--seed` loads two athletes in the middle of a two-week phase, with eight weeks of earlier lifting. Their record IDs overlap. Aurora has a workout today; Borealis rests today and trains tomorrow. `POST /__dev/reset` restores that state around the current clock; send `{"seed":false}` to start empty. Stopping the server discards data and tokens. `POST /__dev/mcp-key` with `{"athlete":"aurora","scopes":["read"]}` makes an MCP key; leave out `scopes` for all three.

In tests, `startDevServer` accepts `table`, `issuer`, `clock` and `logger`, and returns the ones it uses. `mount` adds another adapter's handlers on the same port.

`POST /__dev/clock` sets the time that services see, for midnight and DST tests. Send `{"now":"2026-03-08T07:59:00.000Z"}` to fix it, `{"advanceSeconds":60}` to move it, or `{"now":null}` for real time. To seed around another date, set the clock and then reset. Tokens keep using real time. Set the browser's clock too, because the API refuses an `at` more than five minutes ahead of its own.

## Add a route

1. Write the operation in `services/` and export it from `index.ts`. Take a `TenantStore` and validated input.
2. Add an entry to `http/routes.ts`:

~~~ts
{
  method: 'PUT',
  path: '/sessions/{sessionId}',
  permissions: [PERMISSIONS.plan],
  handle: async ({ store, params, body, service }) => ({ body: await updateSession(store, params.sessionId!, body(UpdateSessionSchema), service) }),
}
~~~

`template.yaml` already forwards every path. `body(schema)` answers 422 with field paths, `page()` reads `limit`, `cursor` and `order`, and thrown `ServiceError`s become responses. A path parameter is unchecked text until a schema or a `keys.*` builder parses it; validate it so that a bad ID answers 422 instead of 500.

## Store rules

- **The partition comes from the principal.** No method accepts one, and the owner in an MCP key's lookup item is always the principal too. `keys.*` rejects IDs containing `#`.
- **Revisions.** `put(record, expectedRevision)` stores `expectedRevision + 1`; 0 creates. A stale write throws `RevisionConflictError` with `currentRevision`. `append` is for immutable records, such as each revision of a set.
- **Operations.** Wrap each client mutation in `store.withIdempotency(operationId, payload, (tx) => …)`. Queued writes, the result and the operation record commit in one transaction. Put the action name and expected revision in `payload`. The callback may run again, so keep other side effects out. One operation writes at most 99 records, and DynamoDB limits an item to 400 KB, including the stored result. Operation IDs belong to one client: the app's are `OP#<id>`, and each MCP key's are `OP#<key ID>#<id>`, chosen by the store from the verified credential. So nothing a key writes can take an ID that the app uses.
- **Server's own changes.** Use `store.transact((tx) => …)` for a change that is harmless to repeat, such as revoking a key. Never invent an operation ID: clients choose those, so an invented one can be taken.
- **Reading records.** `store` leaves out fields it does not know, at any depth, so that a rollback can read what a newer release wrote. Everything else must match the schema. Requests stay strict.
- **Retention.** Operation records expire after 90 days. A later retry then fails on its stale revision.
- **Pages.** 1-100 items, 25 by default. A cursor holds only a position and a digest of the athlete and query. Another athlete's cursor answers 422.
- **Indexes.** `history` lists a record by exercise and `timeline` lists it by time. Both are eventually consistent. Only the current revision of a performed set has `history`, so corrected and undone revisions never appear.
- **Whole ranges.** `readAll` reads every page of a range.
- **Exports** include every record type automatically, except operation records and MCP keys.

## Stored records

| Key | Holds |
|---|---|
| `PHASE#<phase>` | The phase without its workouts. Its revision guards every plan edit |
| `DAY#<date>#<phase>#<occurrence>` | One planned day on its effective date: its own copy of the workout, its exceptions, and the latest session. If that session began offline from an older version, also what was trained: the day then shows that, and the plan keeps the newer workout |
| `SESSION#<session>` | The session with its prescription snapshot |
| `ACTIVE#<session>` | Exists while the session is unfinished |
| `SET#<session>#<set>#<revision>` | One observation. Never changes |
| `RESULT#<session>#<set>` | The latest revision of that set. The only one in exercise history |
| `EXEC#<session>` | Cursor and timer |
| `METRIC#<kind>#<observed at>` | One body measurement with all its revisions, at most 50. The key holds the current observation date and the time of day it was entered, so correcting the date moves the record |
| `MCPKEY#<key>` | One MCP key's label, scopes, dates and last use. DynamoDB deletes it some time after it expires |
| `MCPKEYS` | Its revision rises with every new key, so two requests at once cannot both take the last place |

One item is outside the athlete's partition: `MCPKEY#<key>` / `LOOKUP` holds a key's owner and the SHA-256 of its secret. A presented key names only itself, so the verifier starts there and needs no scan. It then reads the athlete's own record, and refuses the key if either is missing. A last use is written at most every five minutes, and a failure to write it is ignored.

One publish can change 98 days, because it commits as a single transaction. A moved day counts twice.

## Plan edits

`GET /phases/{id}` returns the phase as a coach edits it. Remove `revision` and `updatedAt`, change it, dry-run it with `POST /phases/evaluate`, then `PUT` it with the revision you read. The dry run applies every publish rule and writes nothing. Issue paths for both are relative to the draft.

The dry run also returns `diagnostics`: the loads, effort, rest and time of days still ahead, checked against the athlete's equipment and history. Each has a path, a severity (`error`, `warning` or `info`), a code, a remediation and sometimes a `suggestedLoad`. They are advice. They never affect `valid` or stop a publish, so address their errors first. Errors come first, at most 200 are returned, and `diagnosticsOmitted` counts the rest. `null` means that the draft was too broken to check. [@spark/analytics](../packages/analytics/README.md#plan-checks) lists the codes and thresholds. Substitutions are not checked.

A republish merges as follows. Anything the draft asked for and did not get comes back as a warning, and `summary` lists what changed.

1. A day with a session stays as it was, and so does a day that has passed. The draft may leave them out.
2. On other days the draft wins, but the athlete's own moves, skips and substitutions stay. The coach's earlier ones are replaced.
3. An upcoming day missing from the draft is removed, unless the athlete changed it.

The server records who made a change (`by`) from the verified client. `PATCH /phases/{id}/workouts` changes named upcoming days. Two upcoming days cannot share a workout ID with different content.

Rescheduling moves one day, restores it if it was skipped, and refuses dates before today. It also plans a missed or abandoned workout again. A substitution applies to one day. Without a `load` the athlete chooses it, since the old load belongs to another movement. Started and finished workouts refuse all of these.

## Mutations, retries and conflicts

Every mutation is `{"operationId","expectedRevision","payload"}`. Create one `operationId` per user action and keep it for every retry.

| Answer | Meaning | What a queue should do |
|---|---|---|
| 200 | Applied, or applied earlier: a retry returns the first response unchanged | Remove it |
| 409 `revision_conflict` | `expectedRevision` is stale. Nothing was written. `currentRevision` is the revision to reread, or 0 if there is no record | Show the conflict. Send the athlete's decision as a new operation |
| 409 `operation_conflict` | The ID was used for a different request | A client bug. Do not retry |
| 422 `validation_failed` | The request can never succeed as it is. `issues[].code` says why | Show it and stop |
| 404 | No such phase, day, session or set for this athlete | Show it and stop |
| 503, 5xx, no answer | Unknown whether it was applied | Retry the same operation |

A failed operation is not recorded, so its ID can be sent again. When two different writes race and the caller's revision is still right, the server reruns the loser.

`expectedRevision` refers to:

| Mutation | Revision of | Depends on order |
|---|---|---|
| Publish, update, reschedule, skip, substitute | The phase. Every edit adds one | Yes |
| Log, correct, skip or undo a set | That set: `setRevisions[targetId]`, or 0 if absent | Only within one set. Sets never conflict with each other or with the session |
| Save execution | The execution state, 0 at first | Yes |
| Pause, resume, annotate, complete, abandon | The session. Each change adds one | Yes |
| Start | Always 0 | Before anything else in that session |
| Create an MCP key | Always 0 | No |

These are safe to repeat with a new operation ID and any revision, and change nothing the second time: complete a completed session, abandon an abandoned one, pause while paused, resume while running. Undoing an undone set also changes nothing, but needs its current revision.

For offline work:

- **Session IDs.** The client chooses `sessionId`. If the workout already has an unfinished session, start returns that one with `created: false`. Point queued writes at `session.id`.
- **Snapshots.** Send `snapshot` with a session that began offline. It keeps the prescription the athlete saw, even if the coach has since changed or removed the day.
- **Times.** Send `at` for when it happened. `recordedAt` is always the server's time.
- **Late sets.** Sets can be logged and corrected after a session ends. Execution state cannot.
- **Finished elsewhere.** Starting a finished workout answers 422 `already_finished`.

Logging starts at the target and applies `actual`; an empty payload is "Nailed it". Correcting starts at the last result, or at the target if the set was skipped or undone. In `actual`, null clears a field. Effort is stored only when sent. Changing the exercise clears the load unless one is sent.

`blockStarts` on save execution, complete and abandon records when each block began. The earliest time per block is kept. Unknown blocks are ignored and times are held between the session's start and now, so this bookkeeping never fails a request.

Execution state never logs a set or ends a session, not even at stage `finished`. Pausing a session does not pause its timer; save the timer with `PUT /sessions/{id}/execution`.

## Today and the calendar

The local day comes from the profile's time zone, so both need a profile. A session keeps the date it started on. `GET /today` answers with the first `kind` that applies: `resume`, `workout`, `recap`, `rest`. Missed days are listed and never change that. When a workout is trained on another date, its planned day shows the outcome and the training day lists the session.

## Routes

| Method and path | Permission |
|---|---|
| `GET /health` | None |
| `GET /me`, `GET /profile` | read. Goals, restrictions, preferences and background also need sensitive |
| `PUT /profile` | plan. Sending those three also needs sensitive |
| `GET /records/{type}`, `GET /export` | read, sensitive |
| `GET /today` | read |
| `GET /calendar?from&to` (100 days), `GET /workouts?date` | read |
| `GET /phases`, `GET /phases/{phaseId}` | read |
| `POST /phases/evaluate` | read |
| `PUT /phases/{phaseId}` | plan |
| `PATCH /phases/{phaseId}/workouts` | plan |
| `GET /phases/{phaseId}/workouts/{occurrenceId}` | read |
| `GET …/{occurrenceId}/comparables?targetId&exercise` | read |
| `GET …/{occurrenceId}/ghost` | read. The best earlier run of each block, to race |
| `POST …/{occurrenceId}/reschedule`, `/skip`, `/substitute` | plan |
| `GET /sessions?from&to`, `GET /sessions/{sessionId}?revisions=true` | read |
| `GET /sessions/{sessionId}/exceptions`, `/records`, `/comparables?targetId&exercise` | read |
| `GET /sessions/{sessionId}/ghost` | read. As above, from runs before this session |
| `GET /exercises/{exercise}/history?from&to` | read |
| `GET /progress?phaseId` | read |
| `GET /progress/records?exercise` | read |
| `GET /progress/trends?exercise&phaseId&from&to` | read. Mood also needs sensitive |
| `GET /progress/exercises/{exercise}?phaseId&from&to&pinReps&pinLoad` | read |
| `GET /progress/exercises/{exercise}/history?…` | read |
| `POST /sessions`, `PATCH /sessions/{sessionId}` | plan, athlete only |
| `POST /sessions/{sessionId}/pause`, `/resume`, `/complete`, `/abandon` | plan, athlete only |
| `PUT /sessions/{sessionId}/execution` | plan, athlete only |
| `PUT` (log) and `PATCH` (correct) `/sessions/{sessionId}/sets/{targetId}` | plan, athlete only |
| `POST /sessions/{sessionId}/sets/{targetId}/skip`, `/undo` | plan, athlete only |
| `POST /targets/candidates` | read |
| `GET /metrics?kind`, `GET /metrics/latest-body-weight?on&asOf` | read, sensitive |
| `POST /metrics`, `PATCH /metrics/{metricId}`, `POST /metrics/{metricId}/void` | plan, sensitive, athlete only |
| `GET /mcp-keys`, `POST /mcp-keys`, `DELETE /mcp-keys/{keyId}` | all three, athlete only |

Session, history and metric lists are newest first; `order=asc` reverses them. "Athlete only" means Spark's own client: a delegated one gets 403. MCP keys are not tokens, so all of these routes answer them with 401. Without `spark/sensitive`, reads leave out notes, mood, readiness and set feedback.

`POST /mcp-keys` takes `label`, `scopes` (always including `read`) and optional `days`, 90 by default and at most 366. The answer holds the key once. A retry of the same operation returns `key: null` with the key's details, because the secret is not stored; revoke it and create another. A sixth live key answers 422 `key_limit`. `DELETE` needs no body, and answers the same for a key that is already gone. It has no operation record: it deletes whatever is left of the key, even if one of its two items is missing or unreadable.

`PUT /profile` replaces the whole profile. A caller without `spark/sensitive` cannot see or send goals, restrictions, preferences, background, birth year, height and `strengthSex`, and the stored ones are kept.

`POST /targets/candidates` takes `{"requests":[{"exercise","sets","reps","restSeconds","targetRpe"}]}`, 1 to 20 of them, with `repsInReserve` in place of `targetRpe` if you prefer, and `boxHeight` for a movement that uses a box. It is a POST only because of the body: it writes nothing. `candidates` follows the order of the requests. [Target weights](../packages/analytics/README.md#target-weights) gives the rules.

**Body weight stays private in analytics too.** A bodyweight total minus its load is the athlete's weight. `loadAnalyticsInput(store, now, { sensitive })` therefore includes body weights only for a sensitive caller. For others `totalLoad` is null, and `explainPrivateTotals` adds a limitation saying that body weight is private. The strength score is `private` for them. The answer is the same whether or not a weight is recorded. Pass `sensitive` from the verified permissions, and wrap every new analytics result.

## Responses

Errors are `{"error":{"code","message","requestId"}}`.

| Status | Code | Extra |
|---|---|---|
| 400, 413 | `invalid_json`, `body_too_large` (1 MB), `response_too_large` (5 MB) | |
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
| `spark/plan` | Changes. Logging also needs Spark's own client |
| `spark/sensitive` | Raw records and exports, which carry notes, mood, readiness and measurements |

Spark's own client sends ID tokens and holds all three. The HTTP function trusts only that client. The MCP function trusts only [MCP keys](../mcp/README.md#keys), whose scopes `read`, `plan` and `sensitive` are these permissions. What a key changes is recorded as the coach's work. `TrustedClient` also knows a `delegated` kind, for access tokens with these scopes. Nothing deployed uses it.
