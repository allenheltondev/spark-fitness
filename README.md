# Spark Fitness

Spark is a mobile workout companion. Preview the whole session, train one block at a time, and race your own history. Spark the character shows how hard to push, then finds something ridiculous to do during rest.

**Status** • In progress. Today, Calendar, guided training, offline logging and sync, progress charts and trends, target weights, settings and the MCP server for coaches exist. Staging and production are [deployed](docs/deployment.md). The whole coaching loop passes an automated [acceptance run](docs/acceptance.md) for two athletes; its checks on real devices and accounts are still to do. A private [Spotify prototype](docs/spotify.md), with a playlist for how each workout opens, is off by default and tested only against a simulated player. Follow the [build order](docs/roadmap.md).

[Build order](docs/roadmap.md) · [Design and motion](docs/design.md) · [Architecture](docs/architecture.md) · [Analytics](docs/analytics.md) · [Acceptance](docs/acceptance.md) · [Coaching](COACH.md) · [Contributing agents](AGENTS.md)

![Workout overview, strength, superset and circuit concepts](docs/design/workout.webp)

## Develop

Use Node 22 (`.nvmrc`). No cloud credentials needed.

~~~sh
npm ci
npm run check                     # lint, typecheck, test, build
npx playwright install chromium   # once, if the browser is missing
npm run e2e                       # phone-sized Chromium against the Vite dev server
npm run e2e -- issue-11           # only the acceptance run, two athletes and their coaches
npm run dev -w @spark/app          # opens as a fictional athlete, no API
npm run dev -w @spark/api -- --seed   # local API, in-memory store, synthetic tokens
npm run dev:all -w @spark/mcp -- --seed   # the same API plus the MCP server. Prints a key
~~~

Run one workspace with `-w`, for example `npm test -w @spark/domain`. Set `E2E_PORT` if 5173 is taken. Specs write synthetic phone evidence to `docs/evidence/`. The character playground at `/playground` exists only in dev builds. The playground includes all 21 illustrated clips and the music player on a simulated Spotify. See [docs/sprites-handoff.md](docs/sprites-handoff.md).

The service worker exists only in production builds. [app/src/offline](app/src/offline/README.md) explains what works offline and how changes reconcile. For lost answers, conflicts and leaked keys, see [Recover](docs/acceptance.md#recover).

A pull request into `main` deploys to Staging, and merging it deploys to Production. See [docs/deployment.md](docs/deployment.md) for setup and rollback.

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

A coach publishes a plan over MCP, with a key the athlete made in Settings. The athlete opens Today, logs a workout even through a connection drop, corrects a missed rep, and sees the same history the coach can review. No model runs inside Spark.

All example performances are fictional. Keep athlete profiles, training exports, tokens and deployment configuration outside this public project.
