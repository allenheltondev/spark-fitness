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
| `targetCandidate` | A load to consider for a movement and set scheme | `target-epley-inverse-v1`, or `target-carry-forward-v1` as fallback |
| `evaluateWorkoutTargets` | A proposed workout against history, equipment and time | `plan-check-v1` (`PLAN_CHECK_VERSION`) |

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

## Target weights

**Proposed product rules, for the owner to review.** The numbers are `RPE_RESERVE` and `TARGET_RULES` in `src/targets.ts`. Changing one needs a new method version.

`targetCandidate(source, { exercise, sets, reps, restSeconds, targetRpe | repsInReserve }, { equipment })` returns the load as a `Metric<number>` in `candidate`, with `steps` (each line of the working), `estimate`, `comparison`, `flags` and `needsReview`. No step ever raises the load.

**1. Reserve.** The effort cap maps to reps in reserve. The result always states it.

| RPE | 10 | 9.5 | 9 | 8.5 | 8 | 7.5 | 7 | 6.5 | 6 | 5.5 | 5 | below 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Reps in reserve | 0 | 0.5 | 1 | 1.5 | 2 | 2.5 | 3 | 3.5 | 4 | 4.5 | 5 | not modeled: fallback, and a review flag |

**2. Estimate** (`target-epley-inverse-v1`). For barbell bench, squat and deadlift, when reps plus reserve is 12 or less: the latest session's estimate ÷ `epleyFactor(reps + reserve)`. The latest estimate is never above the best one, so neither is the load.

**3. More sets.** One set does not show that the rest will follow. Take off 2.5% for each set after the first, 10% at most.

**4. Caps**, from the last session with *similar work*: working sets of the same variant prescribed within 2 reps of the request. They apply to an estimate when that session is at most 28 days old, and always to a fallback.

- After a miss: at most 5% below the lowest missed load, or 10% if the set fell 3 or more reps short.
- After discomfort, form breakdown or assistance: no heavier than the lightest flagged load.

**5. Round down** to a load the equipment can make. If the profile has no increments, use the heaviest load the athlete has already used that fits, and flag it.

Example: 150 lb × 6 Hard is an estimate of 180 lb. For 3 × 5 at RPE 8, 180 ÷ (1 + 7/30) = 145.9, less 5% = 138.6, down to 135 lb.

**Fallback** (`target-carry-forward-v1`), when step 2 does not apply:

- Start from the last clean similar session: the load held for as many sets as are asked for, each with at least the requested reps. After a miss in the latest similar session, start from the missed load and take off the miss step instead.
- Take off 2.5% for each set more than were done that day, 10% at most.
- Take off 5% if the sets were rated harder than the new cap. Maxed leaves 0 in reserve, Hard up to 2 and Solid up to 4. An unrated set changes nothing and is flagged.
- For a supported lift, never pass what the best estimate allows for the reps and reserve.

**Never a max.** One rep with less than one in reserve returns `max_attempt` and no load.

**Bodyweight movements** carry the added load forward unchanged, which needs no body weight. A percentage off is a share of the total moved, so it does. Without one the answer is `body_weight_unavailable`.

**Flags.** Warnings need a word with the athlete first: `recent_miss`, `discomfort`, `form_breakdown`, `assisted` (all within 28 days, or in the last similar session), `stale_evidence` (over 42 days old), `effort_above_target`, `effort_not_modeled`, `shorter_rest` (less than last time) and `increments_unknown`. For information: `effort_unknown`, `unlogged_sets`.

**No number** comes back for `no_observations`, `no_qualifying_sets`, `unsupported_exercise`, `unknown_exercise`, `review_required` (only flagged sets), `equipment_unavailable`, `increments_unknown`, `below_minimum`, `body_weight_unavailable` or `max_attempt`. `missing.message` says what would help.

## Plan checks

`evaluateWorkoutTargets(source, workout, profile)` returns diagnostics with paths relative to the workout. The thresholds are `PLAN_RULES` in `src/targetsEvaluation.ts`, also proposed. Run it on a workout that passed validation.

| Severity | Code | When |
|---|---|---|
| error | `equipment_unavailable` | The profile lists equipment, but not all the movement needs |
| error | `load_not_feasible`, `load_below_minimum` | The implement cannot make the load. Suggests the nearest below |
| error or warning | `load_above_evidence` | Over 15% (error) or 5% (warning) above the unrounded candidate. Always a warning for a fallback. Without `targetRpe` it allows for no reserve |
| warning | `effort_above_energy` | RPE above what the energy goes with: Chill 6, Excited 8, Determined 9, Ember and Ignition 9.5 |
| info | `effort_below_energy` | RPE below its start: Excited 5, Determined 6, Ember 7, Ignition 8 |
| warning | `energy_without_cap` | Ignition without `targetRpe` |
| warning | `max_attempt` | A single above RPE 9 or without a cap |
| warning | `missing_rest`, `short_rest` | Under 90 s before the next set of the movement, after a loaded set at RPE 8 or more. Rest in a superset adds up |
| warning | `duration_over_availability` | The longer of `estimatedMinutes` and the time from sets and rest exceeds `availability.sessionMinutes` |
| warning | `recent_miss`, `discomfort`, `form_breakdown`, `assisted`, `stale_evidence` | As for candidates, once per movement |
| info | `insufficient_evidence`, `estimate_unsupported`, `effort_unspecified`, `measure_not_estimated`, `increments_unknown`, `body_weight_unavailable` | What could not be checked, and why. Once per movement |

Golden outputs are in `src/fixtures/*.json`. After an intended change, bump the method version, run `npx vitest run -u` here and review the diff.
