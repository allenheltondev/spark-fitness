# Spark Fitness

Spark is a mobile workout companion. Preview the whole session, train one block at a time, and race your own history. Spark the character shows how hard to push, then finds something ridiculous to do during rest.

**Status** • In progress. Contracts, analytics, the shell, authentication and tenant-scoped persistence exist. Nothing is deployed. Follow the [build order](docs/roadmap.md).

[Build order](docs/roadmap.md) · [Design and motion](docs/design.md) · [Architecture](docs/architecture.md) · [Analytics](docs/analytics.md) · [Coaching](COACH.md) · [Contributing agents](AGENTS.md)

![Workout overview, strength, superset and circuit concepts](docs/design/workout.webp)

## Develop

Use Node 22 (`.nvmrc`). No cloud credentials needed.

~~~sh
npm ci
npm run check                     # lint, typecheck, test, build
npx playwright install chromium   # once, if the browser is missing
npm run e2e                       # phone-sized Chromium against the Vite dev server
npm run dev -w @spark/app          # opens as a fictional athlete, no API
npm run dev -w @spark/api -- --seed   # local API, in-memory store, synthetic tokens
~~~

Run one workspace with `-w`, for example `npm test -w @spark/domain`. Set `E2E_PORT` if 5173 is taken. Specs write synthetic phone evidence to `docs/evidence/issue-<n>/`. The character playground at `/playground` exists only in dev builds. Deployment and rollback steps are in [docs/deployment.md](docs/deployment.md), written but not executed. The playground includes illustrated and placeholder clips. See [docs/sprites-handoff.md](docs/sprites-handoff.md).

| Workspace | Holds |
|---|---|
| `app` | React and Vite client |
| `api` | Lambda handlers and application services |
| `mcp` | Streamable HTTP MCP adapter |
| `packages/domain` | Schemas and contracts |
| `packages/analytics` | Shared formulas |
| `packages/animations` | Spark character and motion |
| `packages/ui` | Shared components |

Packages export TypeScript source, so nothing needs a pre-build. Each `src/handlers/<name>.ts` in `api` or `mcp` bundles to `dist/<name>/index.mjs`.

## First usable release

An authorized coach publishes a plan over MCP. The athlete opens Today, logs a workout even through a connection drop, corrects a missed rep, and sees the same history the coach can review. No model runs inside Spark.

All example performances are fictional. Keep athlete profiles, training exports, tokens and deployment configuration outside this public project.
