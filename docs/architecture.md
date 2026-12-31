# Proposed architecture

React/Vite PWA on S3 and CloudFront → API Gateway → Lambda services → DynamoDB. A separate Streamable HTTP MCP adapter calls the same application services. SAM defines deployment. Use TypeScript workspaces app, api, mcp and packages/{domain,analytics,animations,ui}. No embedded LLM.

## Isolation and persistence

Use @readysetcloud/ui/auth with Spark's app client in the shared Cognito pool. Verify credentials and intended audience or client, issuer, expiry and token use before resolving sub. MCP accepts personal keys that the athlete makes in Settings, and nothing else. A key maps to its owner's sub on every request and carries separate read, planning and sensitive-data permissions. Only the athlete's own sign-in can create, list or revoke keys. This replaced an OAuth client, whose setup depended on each assistant. A supplied athlete ID never selects a partition.

Partition by USER#<sub>. Sort by PROFILE, PHASE#<id>, DAY#<local-date>#<phase>#<occurrence>, SESSION#<id>, SET#<session>#<id>#<revision> and METRIC#<kind>#<time>. Each DAY holds its own copy of the workout, so PHASE stays small. RESULT, ACTIVE and EXEC hold the current set results, unfinished sessions and execution state. MCPKEY#<id> holds one MCP key's details; its hash is in the only item outside a user's partition, which leads from a key to its owner. See [api/README.md](../api/README.md#stored-records). Exercise history index uses user plus exercise variant and time plus set ID, and holds current results only. The same index lists sessions by start time. Scope cursors to the athlete, and idempotency records to the athlete and the client that sent them. Keep raw observations and rebuild derived views after corrections. Bound page sizes. Avoid tokens and sensitive fields in logs.

## Contracts

Version payloads. Use stable IDs, UTC instants, local calendar dates and IANA zones. Store explicit units and load basis. Example set target inside a block:

~~~json
{"schemaVersion":1,"id":"s3","exercise":"bench.flat.barbell","load":{"value":100,"unit":"lb","basis":"total"},"reps":5,"restSeconds":120,"targetRpe":8,"energy":"determined"}
~~~

- Phase holds start date, duration, weekly emphasis, schedule, revision and exceptions. One occurrence can move independently. Republishing keeps started days, past days and the athlete's own changes.
- Workout holds ordered blocks with solo, superset or circuit type, rounds, movement order and transition or round rest. A block can instead start each round on a fixed interval. Targets can vary by set. Support reps, duration or distance, plus explicit equipment and substitutions.
- Session snapshots the prescription at start. Each result links target ID, actual movement, load, reps or elapsed time, completion status, optional effort and feedback. Corrections supersede prior results. Keep readiness and mood optional.
- Session state tracks block, round, movement, set, timer deadline and paused remainder. Persist each transition locally. Use absolute deadlines, recompute on resume and avoid auto-crediting work. Queue mutations by subject with operation IDs. A retry returns the same result. Surface conflicting revisions without silent overwrite. Clear private state on sign-out after handling unsynced changes.

## MCP contract

Expose COACH.md as a resource. Support get_coaching_brief, get_athlete_context, get_phase, get_workout, get_exercise_history, get_workout_exceptions, get_exercise_analytics, get_progress_summary, list_records, get_body_metrics, get_target_weights and get_trends. Allow authorized update_profile, publish_phase, update_workouts and reschedule_workout. Use evaluate_workout for nonmutating previews. Return field paths, severity and remediation for validation errors. Writes carry expectedRevision and operationId. Provide stable pagination, timestamps and identical metric provenance across clients.

## Acceptance scenario

Publish a synthetic two-week plan after dry-run. Open Today, start a superset, disconnect, log five prescribed reps, then correct to four. Reload during rest. Reconnect and replay twice. Confirm one effective result, original target five, actual four and one exception through MCP. Verify another subject sees none of it. Move tomorrow's workout without changing today's history. Recompute the summary after correction.
