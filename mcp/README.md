# @spark/mcp

A Streamable HTTP MCP server for one athlete's coach. It turns each request's key into its owner and calls the same services and analytics as the HTTP API. It holds no rules or formulas of its own.

**Not validated:** no real assistant has connected to a deployed stack with a key. See [MCP for coaches](../docs/deployment.md#mcp-for-coaches).

## Tools and resource

Every key has `spark/read`.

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
| `get_body_metrics` | `spark/sensitive` | Body weight or one circumference, paged, and the latest body weight |
| `get_target_weights` | `spark/read` | A load to consider for up to 20 movements and set schemes, with evidence and review flags |
| `evaluate_workout` | `spark/read` | Dry run of `publish_phase` or `update_workouts`, plus `diagnostics` on loads, effort, rest and time. Writes nothing |
| `get_trends` | `spark/read` | Trends over 12 weeks: estimated strength with its backtest and any forecast, density and pace of one exercise. Mood needs `spark/sensitive` |
| `publish_phase` | `spark/plan` | Create a phase or replace its upcoming days |
| `update_workouts` | `spark/plan` | Replace the prescription of named upcoming days |
| `reschedule_workout` | `spark/plan` | Move one workout |
| `update_profile` | `spark/plan` | Replace the whole profile. A visible field left out is erased: read, change, write back |

`spark/sensitive` adds goals, restrictions, preferences, training background, birth year, height, the sex used for the strength score, that score, body measurements, session notes, mood, readiness and set feedback. Without it those fields are absent, and `update_profile` keeps the stored ones and refuses new ones. Totals of bodyweight movements are absent too, because they reveal body weight, and a limitation says so. The reason on a moved or skipped day is part of the plan, so `spark/read` shows it, as the HTTP API does.

Logging a workout or a measurement is for the athlete and has no tool.

## Behavior

- **Discovery** lists only what the key may use, so an assistant doesn't plan around a tool that will fail. This is safe because every request carries its own identity. Calls check permission again: a hidden tool answers `forbidden`.
- **Identity** comes from the key. No tool takes an athlete ID, and unknown top-level arguments are ignored. Unknown fields inside a phase, workout or profile are errors.
- **Results** carry `structuredContent` and the same JSON as text after a short summary, because clients differ in which one the model sees. There is no `outputSchema`.
- **Failures** are tool results with `isError` and `structuredContent.error`: `code`, `message`, and where they apply `issues`, `currentRevision` and `remediation`. Codes: `validation_failed`, `revision_conflict`, `operation_conflict`, `not_found`, `forbidden`, `busy`, `result_too_large`, `internal`.
- **Writes** need `expectedRevision` and `operationId`. Repeating a request returns the first result. After `revision_conflict`, reread, reconcile, and send a new `operationId`.
- **Pages** share the first page's `asOf`, so sessions started later do not shift them. History and records also ignore later corrections; `get_workout_exceptions` shows each session's current results. A cursor works only for the same athlete, tool and arguments.
- **Diagnostics** from `evaluate_workout` never affect `valid`: a plan can be publishable and still ask for a load the athlete cannot make. Address their errors too. Checks that need body weight say so to a caller without `spark/sensitive`.
- **Metrics** are what `@spark/analytics` returns, with two additions: the limitation about private body weight, and `exclusionsOmitted` on a figure with over 20 exclusions, which keeps the newest 20.

## Keys

A key is `sparkmcp_<id>.<secret>`: 8 random bytes in hex, then 32 in base64url. The athlete makes it in the app under Settings, over [`/mcp-keys`](../api/README.md#routes). Spark stores a SHA-256 of the secret and compares it in constant time. No tool creates, lists or revokes keys.

Keys are the only credential. Spark's own ID token is refused here: it holds every permission, and what it wrote would count as the athlete's work instead of the coach's.

## HTTP

| Route | Access |
|---|---|
| `POST /mcp`, deployed as `/api/mcp` | `Authorization: Bearer sparkmcp_…` |

There are no sessions and no streams, so `GET` and `DELETE /mcp` answer 405. Every request gets a new server and transport. A missing or bad key answers 401 with `WWW-Authenticate: Bearer`, and only the log says why. If the table cannot be read the answer is 503, so an assistant does not discard a good key. Logs hold request IDs, key IDs, timings, tool names and outcomes, never keys, arguments or identity.

| Variable | Meaning |
|---|---|
| `TABLE_NAME` | As for the HTTP function |
| `ALLOWED_ORIGINS` | Optional browser origins. Any other `Origin` is refused; clients that send none pass |

## Local development

```sh
npm run dev -w @spark/mcp                                 # http://127.0.0.1:8788/mcp, seeded
npm run dev:all -w @spark/mcp -- --port 8787 --seed       # the same server, with your own port and seed
curl -s http://127.0.0.1:8788/__dev/mcp-key -d '{"athlete":"borealis","scopes":["read"]}'
```

One process serves the API's routes and `/mcp` from one memory table, so a set logged in the app shows up here. It keeps two synthetic athletes, `aurora` and `borealis`. With `--seed` it prints a key for Aurora at the start. `/__dev/mcp-key` makes more; leave out `scopes` for all three. You can also run the app against it and use Settings. `/__dev/clock` and `/__dev/reset` act on both, as [api/README.md](../api/README.md#local-server) describes. A reset revokes every key.

The repository's [.mcp.json](../.mcp.json) connects Claude Code to port 8787. Export the printed `SPARK_MCP_KEY` first. Set `SPARK_MCP_URL` to use another address.

In tests, `startDevStack({ seed, now, port, … })` starts the same server and returns its `url`, `table`, `issuer`, `clock` and `createKey(athlete, scopes)`. `createDevMcpHandler({ table, clock, logger })` returns the MCP handler alone.

```sh
npm test -w @spark/mcp        # the SDK's client over loopback HTTP
npm run build -w @spark/mcp   # dist/mcp/index.mjs
npm run coach -w @spark/mcp   # after editing COACH.md; a test fails until you do
```

`src/coachProtocol.ts` is generated. `build` and `dev` refresh it.

## Connecting a real coach

The athlete creates a key and gives it to the assistant with the address; [docs/deployment.md](../docs/deployment.md#mcp-for-coaches) has the steps and what a person must still prove. The assistant starts with `get_coaching_brief`.
