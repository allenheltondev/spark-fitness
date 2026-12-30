# @spark/analytics

Spark's only implementation of the rules in [docs/analytics.md](../../docs/analytics.md). Every function is pure and returns plain JSON. The UI, API and MCP call these functions and render `display.text`, so figures and rounding match.

```ts
const data = prepare({ sessions, asOf, unit: profile.preferredUnit }); // one athlete's SessionRecords
latestEstimatedStrength(data, { exercise: 'bench.flat.barbell' });
```

Every function takes that input, or the result of `prepare` to share its work. Optional input: `window` (inclusive local dates), `bodyWeights` (dated readings) and `exercises` (another catalog). Pass every session of the athlete, or results such as records are wrong.

## Functions

| Function | Rule | Method version |
|---|---|---|
| `findComparable`, `comparableQuery` | Last performance of an equivalent slot, any number of weeks back; no match means no ghost | `last-comparable-v1` |
| `pinnedRepsSeries` | Highest load at an exact rep count, per session | `pinned-reps-v1` |
| `pinnedLoadSeries` | Most reps at an exact load, per session | `pinned-load-v1` |
| `bestSinglesSeries`, `bestSingle` | Actual singles, measured | `best-single-v1` |
| `estimatedStrengthSeries`, `latestEstimatedStrength`, `bestEstimatedStrength` | Epley, highest qualifying set per session | `epley-v1` |
| `computeRecords`, `listRecords`, `recordsSetInSession` | Current records; `kind` separates lifted from estimated | `lifted-record-v1`, `epley-v1` |
| `projectedTotal` | Latest estimates within a phase, withheld if incomplete | `projected-total-v1` |
| `achievedTotal` | Actual singles within a required window | `achieved-total-v1` |
| `sessionDensity` | One movement's load × reps per active minute | `density-v1` |
| `ghostLead` | Previous minus current active time at the same set | `ghost-lead-v1` |
| `exerciseHistory` | `get_exercise_history`, paged | `effective-observations-v1` |
| `exerciseAnalytics`, `pinOptions` | `get_exercise_analytics` | per metric |
| `progressSummary` | `get_progress_summary` | `latest-performance-v1`, `session-exceptions-v1`, `adherence-v1` |

Formulas for later features: `epleyEstimate`, `epleyFactor` (divide by it to invert), `densityPerMinute`, `activeElapsedMs`, `ghostLeadSeconds`.

## Result shape

```ts
type Metric<T> = {
  status: 'available' | 'insufficient';
  value: T | null;                                  // unrounded; null when insufficient
  display: { value: number | null; text: string } | null; // rounded, ready to render
  missing?: { code: string; message: string };      // insufficient only
  unit: string | null;                              // 'lb', 'reps', 's', 'lb·reps/min'
  basis: 'total' | 'per-hand' | 'bodyweight' | null; // what a load unit means
  method: string; methodVersion: string; asOf: string;
  sampleSize: number;                               // qualifying sets considered
  sourceIds: SourceRef[];                           // sets behind the value: session, target, result, revision
  exclusions: { reason: string; detail: string; source: SourceRef }[];
  limitations: string[];
};
```

A series value is `{ points, gaps }`. Break the line at a gap; never draw zero. Paged results return `nextCursor`; keep `asOf` and the other arguments fixed between pages. Bad arguments throw `AnalyticsQueryError` with a `field`.

## Decisions

- **What counts.** Unlogged sets are neither used nor excluded.

  | | Warm-ups, assisted | Discomfort, form breakdown | Unknown effort |
  |---|---|---|---|
  | Pinned and singles series | excluded | included and flagged | included |
  | Records, `bestSingle`, achieved total | excluded | excluded (COACH.md: do not reward unsafe reps) | included |
  | Estimates | excluded | excluded | excluded |

- **Partial sets count.** Their reps were performed.
- **Equivalent slot** means the same variant, set role, block type and prescribed measure. The reps achieved may differ. The same round is preferred, then the top set.
- **Ties** keep the earliest set, and equal loads tie across units.
- **`previous` on a record** is what it beat. It is null for a first result, so do not celebrate those.
- **Bodyweight loads** compare as change from body weight. Totals need a reading dated at or before the set.
- **A phase** includes sessions started from it and unplanned sessions during its dates.
- **Density** divides by whole-session active time, because sessions do not store block start times.
- **Ghost lead** needs the same prescribed work performed up to the checkpoint, so skipping sets never looks faster.

Golden outputs are in `src/fixtures/*.json`. After an intended change, bump the method version, run `npx vitest run -u` here and review the diff.
