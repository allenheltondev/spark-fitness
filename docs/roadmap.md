# Build order

Start with #1. After that, domain contracts and character work can proceed independently. The first usable milestone ends at #11. Artwork, music feasibility and deeper analytics can progress separately as prerequisites allow. No automation labels are required by this document.

| Issue | Work | Requires |
|---|---|---|
| [#1](https://github.com/allenheltondev/spark-fitness/issues/1) | Bootstrap the TypeScript workspace and CI | None |
| [#2](https://github.com/allenheltondev/spark-fitness/issues/2) | Define versioned workout contracts and synthetic fixtures | #1 |
| [#3](https://github.com/allenheltondev/spark-fitness/issues/3) | Wire RSC authentication and tenant-scoped persistence | #2 |
| [#4](https://github.com/allenheltondev/spark-fitness/issues/4) | Build the Spark shell and character playground | #1 |
| [#5](https://github.com/allenheltondev/spark-fitness/issues/5) | Implement plan, calendar and session operations | #3 |
| [#6](https://github.com/allenheltondev/spark-fitness/issues/6) | Deliver Today and the full workout preview | #4, #5 |
| [#7](https://github.com/allenheltondev/spark-fitness/issues/7) | Build focused execution, logging and recovery | #6 |
| [#8](https://github.com/allenheltondev/spark-fitness/issues/8) | Add offline execution and reconciliation | #7 |
| [#9](https://github.com/allenheltondev/spark-fitness/issues/9) | Compute comparable sets, records and estimated strength | #2 |
| [#10](https://github.com/allenheltondev/spark-fitness/issues/10) | Expose coaching reads and authorized programming through MCP | #5, #9 |
| [#11](https://github.com/allenheltondev/spark-fitness/issues/11) | Verify the first complete coaching and workout loop | #8, #10 |
| [#12](https://github.com/allenheltondev/spark-fitness/issues/12) | Produce Spark sprites and contextual transitions | #4 |
| [#13](https://github.com/allenheltondev/spark-fitness/issues/13) | Build exercise progress and rest-day stats | #11 |
| [#14](https://github.com/allenheltondev/spark-fitness/issues/14) | Add private athlete settings and body measurements | #5 |
| [#15](https://github.com/allenheltondev/spark-fitness/issues/15) | Calculate target weights and evaluate proposed plans | #10, #14 |
| [#16](https://github.com/allenheltondev/spark-fitness/issues/16) | Build personal ghost races and milestone tracking | #13 |
| [#17](https://github.com/allenheltondev/spark-fitness/issues/17) | Validate Spotify integration before shipping playback | #4 |
| [#18](https://github.com/allenheltondev/spark-fitness/issues/18) | Extend coaching analytics with validated trends | #13, #15 |
