# Spark Fitness

Spark is a mobile workout companion. Preview the whole session, train one block at a time, and race your own history. Spark the character shows how hard to push, then finds something ridiculous to do during rest.

**Status** • Design and implementation backlog. No runnable app yet.

[Build order](docs/roadmap.md) · [Design and motion](docs/design.md) · [Architecture](docs/architecture.md) · [Analytics](docs/analytics.md) · [Coaching](COACH.md) · [Contributing agents](AGENTS.md)

![Workout overview, strength, superset and circuit concepts](docs/design/workout.webp)

## First usable release

An authorized coach publishes a plan over MCP. The athlete opens Today, logs a workout even through a connection drop, corrects a missed rep, and sees the same history the coach can review. No model runs inside Spark.

All example performances are fictional. Keep athlete profiles, training exports, tokens and deployment configuration outside this public project.
