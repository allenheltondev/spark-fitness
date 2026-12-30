# Spark Fitness

Spark is a mobile workout companion. Preview the whole session, train one block at a time, and race your own history. Spark the character shows how hard to push, then finds something ridiculous to do during rest.

**Status** • Workspaces, checks and CI are in place. The app is a placeholder until the [build order](docs/roadmap.md) fills it in.

[Build order](docs/roadmap.md) · [Design and motion](docs/design.md) · [Architecture](docs/architecture.md) · [Analytics](docs/analytics.md) · [Coaching](COACH.md) · [Contributing agents](AGENTS.md)

![Workout overview, strength, superset and circuit concepts](docs/design/workout.webp)

## Develop

Use Node 22 (`.nvmrc`). No cloud credentials needed.

~~~sh
npm ci
npm run check                     # lint, typecheck, test, build
npx playwright install chromium   # once, if the browser is missing
npm run e2e                       # phone-sized Chromium against the Vite dev server
npm run dev -w @spark/app
~~~

Run one workspace with `-w`, for example `npm test -w @spark/domain`. Set `E2E_PORT` if 5173 is taken. Write evidence screenshots to `screenshots/`, which Git ignores.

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
