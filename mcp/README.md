# @spark/mcp

A Streamable HTTP MCP server for one athlete's coach. It verifies each request with `@spark/api`'s authenticator and calls the same services and analytics as the HTTP API. It holds no rules or formulas of its own.

**Not validated:** no real MCP client has completed an OAuth sign-in against the shared rsc-core user pool. See [Before a real coach connects](#before-a-real-coach-connects).

## Tools and resource

Every connection needs `spark/read`.

| Name | Permission | Use |
|---|---|---|
| `spark://coach/protocol` (resource) | `spark/read` | COACH.md, word for word |
| `get_coaching_brief` | `spark/read` | Read first: context, active phase and its revision, schedule, recent sessions, and flags for missing or stale information |
| `get_athlete_context` | `spark/read` | Profile, missing and withheld fields, exercise IDs |
| `get_phase` | `spark/read` | A whole phase, to edit and send back |
| `get_workout` | `spark/read` | One day or date, its session, and optional comparable sets |
| `get_exercise_history` | `spark/read` | Targets beside results, paged |
| `get_workout_exceptions` | `spark/read` | Planned versus actual, for one session or paged |
| `get_exercise_analytics` | `spark/read` | Trends, estimates and records for one exercise |
| `get_progress_summary` | `spark/read` | All exercises, exceptions and adherence |
| `list_records` | `spark/read` | Current records, lifted or estimated, paged |
| `evaluate_workout` | `spark/read` | Dry run of `publish_phase` or `update_workouts`. Writes nothing |
| `publish_phase` | `spark/plan` | Create a phase or replace its upcoming days |
| `update_workouts` | `spark/plan` | Replace the prescription of named upcoming days |
| `reschedule_workout` | `spark/plan` | Move one workout |
| `update_profile` | `spark/plan` | Replace the profile |

`spark/sensitive` adds goals, restrictions, preferences, body weight, session notes, mood, readiness and set feedback. Without it those fields are absent, and `update_profile` keeps the stored ones and refuses new ones. The reason on a moved or skipped day is part of the plan, so `spark/read` shows it, as the HTTP API does.

Logging a workout is for the athlete and has no tool.

## Behavior

- **Discovery** lists only what the token may use, so an assistant doesn't plan around a tool that will fail. This is safe because every request carries its own identity. Calls check permission again: a hidden tool answers `forbidden`.
- **Identity** comes from the token. No tool takes an athlete ID, and unknown top-level arguments are ignored. Unknown fields inside a phase, workout or profile are errors.
- **Results** carry `structuredContent` and the same JSON as text after a short summary, because clients differ in which one the model sees. There is no `outputSchema`.
- **Failures** are tool results with `isError` and `structuredContent.error`: `code`, `message`, and where they apply `issues`, `currentRevision` and `remediation`. Codes: `validation_failed`, `revision_conflict`, `operation_conflict`, `not_found`, `forbidden`, `busy`, `result_too_large`, `internal`.
- **Writes** need `expectedRevision` and `operationId`. Repeating a request returns the first result. After `revision_conflict`, reread, reconcile, and send a new `operationId`.
- **Pages** share the first page's `asOf`, so sessions started later do not shift them. History and records also ignore later corrections; `get_workout_exceptions` shows each session's current results. A cursor works only for the same athlete, tool and arguments.
- **Metrics** are what `@spark/analytics` returns. The one change: a figure with over 20 exclusions keeps the newest 20 and adds `exclusionsOmitted`.

## HTTP

| Route | Access |
|---|---|
| `POST /mcp` | Bearer access token |
| `GET /.well-known/oauth-protected-resource` and `…/mcp` | Public OAuth metadata |

There are no sessions and no streams, so `GET` and `DELETE /mcp` answer 405. Every request gets a new server and transport. A missing or bad token answers 401 with `WWW-Authenticate` and the metadata URL. A token without `spark/read` answers 403 `insufficient_scope`. Logs hold request IDs, timings, tool names and outcomes, never tokens, arguments or identity.

| Variable | Meaning |
|---|---|
| `TABLE_NAME`, `USER_POOL_ID` | As for the HTTP function |
| `MCP_CLIENT_IDS` | Comma-separated delegated Cognito clients. Never Spark's own app client |
| `MCP_RESOURCE_URL` | Optional public URL of `/mcp`. Set it behind a custom domain or CloudFront. Defaults to the API's own domain |
| `ALLOWED_ORIGINS` | Optional browser origins. Any other `Origin` is refused; clients that send none pass |

## Local development

```sh
npm run dev -w @spark/mcp                  # http://127.0.0.1:8788/mcp, or add -- --port 9000
curl -s http://127.0.0.1:8788/__dev/token -d '{"athlete":"aurora","permissions":["spark/read"]}'
```

The server keeps two seeded synthetic athletes, `aurora` and `borealis`, in memory. Leave out `permissions` to get all three. Send the token as `Authorization: Bearer …` from any MCP client that accepts a fixed header. OAuth discovery locally names a fictional pool, so signing in does not work.

`createDevMcpHandler({ table, issuer, clock, logger })` returns the handler alone. Give it another server's table and issuer to see one athlete through both. `startDevMcpServer` takes the same options and listens on 127.0.0.1.

```sh
npm test -w @spark/mcp        # the SDK's client over loopback HTTP
npm run build -w @spark/mcp   # dist/mcp/index.mjs
npm run coach -w @spark/mcp   # after editing COACH.md; a test fails until you do
```

`src/coachProtocol.ts` is generated. `build` and `dev` refresh it.

## Before a real coach connects

The pool needs:

1. A resource server with identifier `spark` and scopes `read`, `plan` and `sensitive`. Cognito then issues `spark/read` and so on. A pool allows one resource server per identifier, so stages that share a pool share it.
2. An app client for the coach's MCP client: authorization code grant with PKCE, that client's callback URL, and only the scopes the athlete may grant.
3. A user pool domain, which serves Cognito's sign-in page.

A person must then prove these with the intended MCP client, because tests use a local issuer:

- The client accepts a preregistered client ID. Cognito has no dynamic client registration.
- It finds Cognito's endpoints from the issuer in our metadata, and Cognito accepts the `resource` parameter that MCP clients send.
- Cognito's sign-in lets the athlete refuse a scope. If it shows no consent page, the client's allowed scopes are the only limit, so register separate clients for separate access.
- The access token carries the athlete's own `sub`, the `client_id` and the scopes. It has no `aud`, so the client ID is what ties a token to Spark.
- `WWW-Authenticate` survives API Gateway and CloudFront under its own name.

After that, a coach adds the `/mcp` URL and the client ID to their MCP client, the athlete signs in and grants access, and the assistant starts with `get_coaching_brief`.
