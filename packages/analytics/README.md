# @spark/analytics

Spark's only implementation of the rules in [docs/analytics.md](../../docs/analytics.md). Every function is pure and returns plain JSON. The UI, API and MCP call these functions and render `display.text`, so figures and rounding match.

```ts
const data = prepare({ sessions, asOf, unit: profile.preferredUnit }); // one athlete's SessionRecords
latestEstimatedStrength(data, { exercise: 'bench.flat.barbell' });
```

Every function takes that input, or the result of `prepare` to share its work. Optional input: `window` (inclusive local dates), `bodyWeights` (dated readings), `strengthSex` (null when not filled in, omitted when private to the caller) and `exercises` (another catalog). Pass every session of the athlete, or results such as records are wrong.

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
| `strengthScore`, `dotsScore` | Estimated total relative to body weight. [Rules](#strength-score) | `dots-v1` |
| `sessionDensity` | One movement's load × reps per active minute | `density-v2` |
| `ghostLead` | Previous minus current active time at the same set. No surface uses it; races use `ghostRace` | `ghost-lead-v1` |
| `ghostBenchmarks`, `ghostRun` | Personal best of each block of a course, and one session's run of it | `ghost-benchmark-v1` |
| `ghostRace` | Time ahead of or behind that best, set by set | `ghost-race-v1` |
| `exerciseHistory` | `get_exercise_history`, paged | `effective-observations-v1` |
| `exerciseAnalytics`, `pinOptions` | `get_exercise_analytics` | per metric |
| `progressSummary` | `get_progress_summary` | `latest-performance-v1`, `session-exceptions-v1`, `adherence-v1`, `dots-v1` |
| `targetCandidate` | A load to consider for a movement and set scheme | `target-epley-inverse-v2`, or `target-carry-forward-v2` as fallback |
| `trendReport` | `get_trends`: trends, backtest, forecast, density, pace decay and mood | `trend-v2`, `strength-backtest-v1`, `strength-forecast-v2`, density as above, `pace-decay-v1`, `mood-pairs-v1` |
| `evaluateWorkoutTargets` | A proposed workout against history, equipment and time | `plan-check-v2` (`PLAN_CHECK_VERSION`) |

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
- **Density** divides by the active time of the blocks that hold the movement. If any of them is untimed, or they were interleaved, it divides by the whole session and says so.
- **Ghost lead** needs the same prescribed work performed up to the checkpoint, so skipping sets never looks faster.

## Strength score

DOTS v1 is total × 500 ÷ P(body weight), both in kg, where P is a fourth-degree polynomial with one set of coefficients for women and one for men. The coefficients and bounds are those of [OpenPowerlifting](https://github.com/sstangl/openpowerlifting/blob/main/crates/coefficients/src/dots.rs). Outside 40 to 210 kg (men) or 40 to 150 kg (women) the nearest bound is used, as published.

- **Total:** the latest estimated max of squat, bench and deadlift from the last 84 days. All three are needed. It is not a competition total, so the score is labelled estimated.
- **Body weight:** the latest reading, at most 42 days old.
- **Sex:** which formula to use, from the profile. Not given and `undisclosed` both mean no score, and only the first asks. There is no default and no average of the two.
- **Privacy:** the score with its total gives body weight away, so without the sensitive permission the answer is `private`, whether or not anything is filled in.
- **Window:** a window that ended earlier moves both periods back to its last day. One that starts later shortens both: neither a lift nor a weigh-in from before it counts.

Example: a woman at 60 kg with a 300 kg total scores 332.6. A man at 100 kg with 500 kg scores 307.8.

Birth year and height feed no calculation. The rep-to-max formula is not adjusted for sex either: the athlete's own sets are better evidence than a population average.

## Ghost races

**Proposed rules, for the owner to review.** They are in `src/ghost.ts`.

`ghostBenchmarks(source, { workout, excludeSessionId?, before? })` gives each block of a workout the run to race. `ghostRace({ session, results, blockId, now, ghost })` compares a session with it, and is the only place a lead is computed. Mood is never read.

- **Block time** runs from the block's start in `session.blockStarts` to the `completedAt` of its last performed set, less pauses. A correction keeps a set's own time.
- **Same course:** the same movements, set roles, rounds, reps, durations, distances, loads, box heights, round intervals and prescribed rest, in order. Otherwise `course_changed`.
- **A rest counts in full**, so cutting one short gains nothing.
- **Not raced:** warm-up blocks, blocks of timed work only, blocks whose rounds start on an interval, blocks with a jump, and any working set prescribed as a single or at RPE 9 or more (`not_raced`).
- **A clean run** does every set as prescribed, in order, at no less than the load, reps, duration and distance asked. Discomfort, form breakdown, assistance, a substitution or a skip disqualifies it and calls a live race off.
- **The best** is the fastest clean run, in whole seconds. A tie keeps the earlier one. If the latest attempt had discomfort or form breakdown there is no race (`review_required`). The same flag earlier today on a movement calls off later blocks that use it.
- **No start time** on any earlier attempt is `no_block_timing`.

## Target weights

**Reviewed and accepted on 2026-12-30**, with the reduction for stale evidence added. The numbers are `RPE_RESERVE` and `TARGET_RULES` in `src/targets.ts`. Changing one needs a new method version.

`targetCandidate(source, { exercise, sets, reps, restSeconds, targetRpe | repsInReserve }, { equipment })` returns the load as a `Metric<number>` in `candidate`, with `steps` (each line of the working), `estimate`, `comparison`, `flags` and `needsReview`. No step ever raises the load.

**1. Reserve.** The effort cap maps to reps in reserve. The result always states it.

| RPE | 10 | 9.5 | 9 | 8.5 | 8 | 7.5 | 7 | 6.5 | 6 | 5.5 | 5 | below 5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Reps in reserve | 0 | 0.5 | 1 | 1.5 | 2 | 2.5 | 3 | 3.5 | 4 | 4.5 | 5 | not modeled: fallback, and a review flag |

**2. Estimate** (`target-epley-inverse-v2`). For barbell bench, squat and deadlift, when reps plus reserve is 12 or less: the latest session's estimate ÷ `epleyFactor(reps + reserve)`. The latest estimate is never above the best one, so neither is the load.

**3. More sets.** One set does not show that the rest will follow. Take off 2.5% for each set after the first, 10% at most.

**4. Stale evidence.** Strength shown long ago may have faded. When the set the load is based on is more than 42 days old, take off 10%. The flag stays. Later caps are not reduced again.

**5. Caps**, from the last session with *similar work*: working sets of the same variant prescribed within 2 reps of the request, on the same box height if it uses a box. The height is the one actually used, and an unknown one matches no request that names one. They apply to an estimate when that session is at most 28 days old, and always to a fallback.

- After a miss: at most 5% below the lowest missed load, or 10% if the set fell 3 or more reps short.
- After discomfort, form breakdown or assistance: no heavier than the lightest flagged load.

**6. Round down** to a load the equipment can make. If the profile has no increments, use the heaviest load the athlete has already used that fits, and flag it.

Example: 150 lb × 6 Hard is an estimate of 180 lb. For 3 × 5 at RPE 8, 180 ÷ (1 + 7/30) = 145.9, less 5% = 138.6, down to 135 lb. From day 43, 138.6 less 10% = 124.8, down to 120 lb.

**Fallback** (`target-carry-forward-v2`), when step 2 does not apply:

- Start from the last clean similar session: the load held for as many sets as are asked for, each with at least the requested reps. After a miss in the latest similar session, start from the missed load and take off the miss step instead.
- Take off 2.5% for each set more than were done that day, 10% at most.
- Take off 5% if the sets were rated harder than the new cap. Maxed leaves 0 in reserve, Hard up to 2 and Solid up to 4. An unrated set changes nothing and is flagged.
- Take off 10% if that load is more than 42 days old, as in step 4. After a miss this comes on top of the miss step, which is part of the start.
- For a supported lift, never pass what the best estimate allows for the reps and reserve.

**Never a max.** One rep with less than one in reserve returns `max_attempt` and no load.

**Bodyweight movements** carry the added load forward unchanged, which needs no body weight. A percentage off is a share of the total moved, so it does. Without one the answer is `body_weight_unavailable`. No percentage goes below bodyweight, or below the most assistance the athlete has logged for the movement: the load stops there and `below_bodyweight` says so. A load already at that floor needs no body weight, because nothing is left to take off. Example: at 150 lb, + 10 lb less 10% is 144 lb, so the answer is bodyweight, for fewer reps.

**Flags.** Warnings need a word with the athlete first: `recent_miss`, `discomfort`, `form_breakdown`, `assisted` (all within 28 days, or in the last similar session), `stale_evidence` (over 42 days old: the load is already 10% lower, but ask about training since then), `below_bodyweight` (a bodyweight movement could not be made as light as the rules ask: use fewer reps per set or an assisted variant), `effort_above_target`, `effort_not_modeled`, `shorter_rest` (less than last time), `increments_unknown` and `slam_rating_unknown`. For information: `effort_unknown`, `unlogged_sets`.

**No number** comes back for `no_observations`, `no_qualifying_sets`, `unsupported_exercise`, `unknown_exercise`, `review_required` (only flagged sets), `equipment_unavailable`, `increments_unknown`, `below_minimum`, `body_weight_unavailable` or `max_attempt`. `missing.message` says what would help.

## Trends

**Proposed rules, for the owner to review.** The numbers are `TREND_RULES` in `src/trendsStats.ts`. Changing one needs a new method version.

`trendReport(source, { exercise, mood })` is the whole answer of `GET /progress/trends` and `get_trends`. `lifts` holds the strength trend of each trained main lift, and `mood` the mood summary. With an `exercise` it adds that movement's `strength`, `density` and `pace`.

**Period.** The 84 days ending today, or ending on the last day of `window` if that has passed. A later `from` shortens it. Today is the date in the time zone of the latest session. Only the backtest looks further back.

### When there is a trend

A trend needs **6 sessions**, **28 days** from the first to the last, and one from the **last 28 days**. Otherwise it is `insufficient`, with `too_few_sessions`, `span_too_short` or `stale`.

- **Rate** (`trend-v2`): the median change per day over every pair of sessions (Theil–Sen), times 7. One odd session barely moves it.
- **Direction:** `up` or `down` only if all three hold. Otherwise it is `none`, and `perWeek` is null so that noise is never quoted as a rate.
  1. Sessions in random order would lean this far at most 1 time in 100 (exact two-sided Mann–Kendall test, ties and same-day pairs count for neither side).
  2. The rate points the same way as most pairs.
  3. The change over the period is at least 1% of the median value, or 1 point for pace.

`none` means that no clear change was seen, not that nothing changed. The test assumes independent sessions, and training is not like that: good and bad weeks come in runs. The limit is 1 in 100 rather than the usual 1 in 20 to make up for it. Nothing corrects for looking at several lifts or on several days. It is a filter, so its probability is not in the output.

**How often it is wrong or misses.** Simulated with 10,000 runs per cell: sessions around 180 lb, weekly unless noted, each with fresh normal noise of 3 lb and keeping a share of the last one's deviation (carry-over). The realistic range is probably 0.3 to 0.6. The first number is the rule (1 in 100), the second what `trend-v1` did (1 in 20).

| % of runs that show a trend | Carry-over 0 | 0.3 | 0.6 |
|---|---|---|---|
| No real change, 6 sessions | 0.3 (1.5) | 0.5 (3.4) | 1.8 (7.2) |
| No real change, 12 sessions | 1.0 (4.7) | 3.4 (11.4) | 10.7 (24.0) |
| No real change, 16 sessions, 5 days apart | 0.9 (3.9) | 3.6 (11.2) | 12.6 (24.4) |
| No real change, 24 sessions, twice a week | 1.0 (5.0) | 4.4 (13.5) | 15.8 (29.6) |
| +0.5% a week, 12 sessions | 56 (84) | 56 (80) | 53 (71) |
| +0.5% a week, 16 sessions, 5 days apart | 74 (92) | 69 (86) | 59 (75) |
| +1% a week, 8 sessions | 38 (74) | 43 (74) | 47 (73) |
| +1% a week, 12 sessions | 99 (100) | 99 (100) | 94 (98) |
| +1% a week, noise of 4.5 lb, 12 sessions | 84 (97) | 80 (95) | 71 (86) |

So at strong carry-over about 1 flat period in 9 still shows a trend, and more with frequent training. Slow gains need the full 12 weeks and are still missed about half the time. Treat a first clear trend as a prompt to look, not as proof.

Also tried, at 12 sessions with carry-over 0.6:

- Correcting for the measured carry-over at 1 in 20. Hamed–Rao gave 26% false trends, or 21% with one lag only. So few sessions cannot show their own carry-over, and removing the line hides more of it.
- Removing the carry-over first (pre-whitening). It gave 6%, but found only 31% of the +1% trends at carry-over 0.3. The version that keeps the trend gave 26% false ones.
- A larger minimum change. With 1 in 100, asking for 3% instead of 1% gave 10.0% instead of 10.7%, and no gain with noise of 4.5 lb.
- 1 in 200. It gave 6.0%, but found 40% of the +0.5% trends at carry-over 0.3 instead of 56%.

Example: 120, 126, 132, 138, 144 and 150 lb, a week apart. All 15 pairs rise, which 2 of 720 orders do either way, so the direction is `up` at 6 lb a week. With one pair out of order the odds are 12 in 720, so `none`: six sessions must all be in order. Seven may have one pair out of order (14 in 5040), but not two (54 in 5040).

### Strength, backtest and forecast

The points are the session estimates of `epley-v1`, with its exclusions. They stay estimates: label them so.

- **Backtest** (`strength-backtest-v1`): each session is held back in turn and predicted only from sessions on earlier dates, within 84 days, that meet the needs above. The latest 12 count, and at least 5 are needed, so weekly training needs 11 weeks. It compares the average miss of the trend line with two baselines on the same sessions: the last result, and the average of the last 3. `beatsBaselines` needs a miss below 90% of the better baseline's.
- **Forecast** (`strength-forecast-v2`): the line continued to the next session at the usual (median) interval, or to today if that has passed. It is withheld with `no_clear_trend`, `backtest_too_short`, `not_better_than_baseline`, `beyond_tested_range` (further ahead than any tested session), `not_current` (the dates have passed), or the reason there is no trend.
- **No probability.** Calibration has not been evaluated, so no field states odds or an interval. A forecast gives its average and largest past miss instead. The history of one lift is short, and the same sessions decide whether to forecast and report the miss, so the true miss can be larger.

### Density and pace

Both use finished sessions only. An abandoned one is `not_finished`. A session is compared only if it is like the latest one with a value; others are gaps with a reason.

- **Density** is `sessionDensity`. Alike means the same movements, set roles and set counts, in order, over the time it divides by. A session timed by block is never compared with one timed as a whole (`different_timing`). Reps and loads may differ, since they are what density measures.
- **Pace decay** (`pace-decay-v1`): a round runs from the end of one working set to the end of the next in the same block, less pauses, so it includes rest. The value is how much longer the later half of the rounds took than the earlier half, in percent. An odd middle round is left out. Rounds of 120, 126, 150 and 144 s give 147 ÷ 123, or 20% slower.
  - It needs 3 sets in a row with the same work and prescribed rest, load included. Every other movement of the round has to match too. The longest such run counts.
  - A round under 10 seconds is `set_time_unreliable`: someone caught up on logging. Slower logging cannot be told from slower work, and a limitation says so.
  - Between sessions, reps, rounds and prescribed rest must match. Loads may differ.
- **Flagged sessions** (discomfort or form breakdown on a working set) stay in the series with `flagged: true` and are left out of the trend. Assisted sets count in neither.

### Mood

`mood-pairs-v1` counts better, same and worse over sessions that ended, abandoned ones included so that bad days are not hidden. The athlete's own `change` wins; without one, the ratings before and after decide. One rating alone is `mood_one_sided`. It needs 5 answers, and always gives both denominators: answered and trained. Below half answered, a limitation says so. It claims no cause, is no score, and feeds no other figure.

Mood is private. Pass `mood: false` for a caller without `spark/sensitive`: the answer is then `private`, the same whether or not any exists.

## Plan checks

`evaluateWorkoutTargets(source, workout, profile)` returns diagnostics with paths relative to the workout. The thresholds are `PLAN_RULES` in `src/targetsEvaluation.ts`, reviewed and accepted on 2026-12-30. Run it on a workout that passed validation.

| Severity | Code | When |
|---|---|---|
| error | `equipment_unavailable` | The profile lists equipment, but not all the movement needs: also a pair, or a ball rated for slams, even when the plan names no load |
| error | `load_not_feasible`, `load_below_minimum` | The implement cannot make the load. Suggests the nearest below |
| error or warning | `load_above_evidence` | Over 15% (error) or 5% (warning) above the unrounded candidate. Always a warning for a fallback. Without `targetRpe` it allows for no reserve |
| warning | `effort_above_energy` | RPE above what the energy goes with: Chill 6, Excited 8, Determined 9, Ember and Ignition 9.5 |
| error | `height_not_available` | The profile lists box heights, but not this one |
| warning | `slam_rating_unknown` | A ball slam, and the profile does not say which balls can be slammed |
| warning | `equipment_change` | In a superset or circuit, a shared implement changes weight with under 60 s (barbell) or 20 s (adjustable dumbbells or kettlebells) of rest since its last use. Weights that are separate pieces need no time. Moving between stations is not modeled |
| info | `equipment_note`, `box_height_unspecified` | What the athlete noted about an item the day needs, and a box movement without a height |
| info | `effort_below_energy` | RPE below its start: Excited 5, Determined 6, Ember 7, Ignition 8 |
| warning | `energy_without_cap` | Ignition without `targetRpe` |
| warning | `max_attempt` | A single above RPE 9 or without a cap |
| warning | `missing_rest`, `short_rest` | Under 90 s before the next set of the movement, after a loaded set at RPE 8 or more. Rest in a superset adds up |
| warning | `duration_over_availability` | The longer of `estimatedMinutes` and the time from sets and rest exceeds `availability.sessionMinutes` |
| warning | `recent_miss`, `discomfort`, `form_breakdown`, `assisted`, `stale_evidence`, `below_bodyweight` | As for candidates, once per movement |
| info | `insufficient_evidence`, `estimate_unsupported`, `effort_unspecified`, `measure_not_estimated`, `increments_unknown`, `body_weight_unavailable` | What could not be checked, and why. Once per movement |

Golden outputs are in `src/fixtures/*.json`. After an intended change, bump the method version, run `npx vitest run -u` here and review the diff.
