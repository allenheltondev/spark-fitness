# Working on Spark

Read README.md and the linked design or technical contract for your change. Start with the issue's prerequisites. Keep changes scoped and document any revised decisions. The roadmap describes intended work, not installed tooling.

- Use strict TypeScript. Share schemas and analytics between transports. Never maintain parallel formulas in chart components, MCP handlers or prompts.
- Resolve athlete identity from verified credentials on every request. Test two users with overlapping record IDs. Keep logs, fixtures, screenshots and PRs free of real user data. Never commit private coaching instructions or credentials.
- Preserve original prescriptions and actual observations. Test duplicate writes, stale revisions and recovery after interruption for mutations.
- UI changes need phone-sized evidence with synthetic data. Check large text, touch targets, reduced motion, keyboard access and one-tap logging. Use docs/design.md when mockups disagree.
- Include tests for changed behavior. Run the relevant workspace checks and report commands and omissions. Until tooling lands, don't claim a build passed. Document the actual commands in README when adding tooling.
- Avoid unrelated dependencies, cloud deployments and live external calls in tests. Use simulated playback, clocks and credentials.
