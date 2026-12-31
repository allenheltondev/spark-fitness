# @spark/domain

The single source of Spark's contracts. Every schema is exported as `XSchema` with its inferred type `X`. Input and output types match, so a parsed value is also a valid payload.

| Module | Holds |
|---|---|
| `primitives`, `time` | IDs, UTC instants, local dates, IANA zones, `localDateInZone`, `addDays`, `daysBetween` |
| `load`, `measure` | `Load`, conversion, comparison, `resolveTotalLoad`, display rounding, distances |
| `exercise`, `catalog` | Variant identity, equipment, `comparabilityKey`, `EXERCISE_CATALOG`, `getExercise` |
| `workout`, `steps` | Set targets, solo, superset and circuit blocks, `flattenWorkout` |
| `duration` | `estimateWorkoutSeconds`, `estimateWorkoutMinutes` |
| `targets` | Request for target weights |
| `phase` | Phase, draft, schedule exceptions, benchmarks, `resolveSchedule` |
| `session`, `results` | Snapshot, set results, corrections, `resolveEffectiveResults`, `deriveSessionExceptions` |
| `execution` | Resumable position and timer, mutation envelope |
| `executionMachine` | `reduceTraining`: what each training event does to the position, timer and results. Also `timerRemainingMs`, `trainingStateOf` |
| `plan` | Views and requests for phases, calendar and Today, `applySubstitutions`, `occurrenceStatus` |
| `logging` | Views and requests for sessions and sets, `applyActual`, `summarizeSession` |
| `profile` | Time zone, units, equipment and increments, availability, private free text, `feasibleLoads`, `roundDownToIncrement` |
| `metrics` | Body weight and measurements, corrections, length conversion |
| `validation`, `validate` | `ValidationIssue`, `PlanDiagnostic`, `validatePhase`, `validatePhaseDraft`, `validateWorkout`, `validateSessionRecord` |
| `fixtures` | Two synthetic athletes with overlapping IDs, plus builders |

## Decisions

- **Shape and meaning are separate.** `XSchema.parse` checks shape only. The `validate*` functions also check references, units, dates and IDs, and return issues with `path`, `severity`, `code`, `message` and `remediation`. Use them on anything a person or coach submits. Semantic checks run once the shape is valid.
- **Unknown fields are errors.** A misspelled `restSeconds` must not vanish from a prescription.
- **One target per round.** Each movement has exactly `rounds` sets, so a target ID names one slot in a session. To do a movement twice in a round, list it twice. IDs for blocks, movements and targets are unique within a workout.
- **Rest.** Set rest runs alongside transition or round rest, and the longer applies. Solo blocks use set rest only. The final step has none.
- **Intervals.** `intervalSeconds` on any block starts each round on a clock, as in an EMOM. Rest is what is left of the interval, so rest after a round is refused except after the last. Running over starts the next round at once with a full interval. A pause stops the clock. `restAfter` holds an estimate, for planned time and comparisons. There is no open-ended block such as an AMRAP; use timed sets in a circuit.
- **Load.** `per-hand` is one implement; the exercise's `implementCount` gives the total. `bodyweight` is the change from body weight, negative when assisted. One exercise uses one unit throughout a phase. Results may use another unit.
- **Rounding.** Convert and compare unrounded. Only `roundForDisplay`, `formatWeight` and `formatLoad` round, to 0.1.
- **Schedule changes are exceptions.** `schedule` keeps original dates. Read effective dates from `resolveSchedule` and the workout to perform from `applySubstitutions`. `by` says whether the athlete or the coach made the change.
- **Views tolerate new fields.** Stored contracts and requests reject unknown fields. Response views (`…View`, `…Summary`, `Calendar`, `TodayView`) ignore them, so an older app survives an API update.
- **Training transitions are pure.** `reduceTraining` takes the time as input. Time alone never logs a set: an expired interval still waits for the athlete. An expired rest keeps its timer at stage `working`, so a screen can say that rest is done.
- **Block starts.** Execution state records when each block was first reached, and an ended session keeps that as `blockStarts`. Both are optional, because older records lack them.
- **Corrections add revisions.** A result keeps its `id` (use the target ID) and takes the next `revision`. The highest revision recorded by `asOf` counts. Undo writes status `voided`, which returns the slot to unlogged.
- **`completed` means performed, not on target.** Four reps of a prescribed five is `completed`; the shortfall is derived. `partial` is a set the athlete marked as cut short. Both are real observations (`isPerformed`).
- **Missing is unknown.** Effort is never defaulted. Unlogged sets are listed apart from exceptions.
- **No athlete ID appears in any payload.** Identity comes from verified credentials.

The catalog is fixed in code. To add a movement, add an entry; never change what an existing ID means. Validators accept another lookup through `{ exercises }`.

## Profile and body metrics

- **Loadings** are written in the unit on the implement: `steps` (dumbbells, stacks), `plates` (bar plus pairs) or `fixed` (kettlebells). `singles` names fixed weights the athlete has one of; a movement with two implements cannot use them. A box can have `heights`, and any item a `note` such as outdoors only. `slamRated` names the balls made for slams: absent is unknown, empty is none. `adjustable` steps mean that the same pair changes weight. `feasibleLoads` and `roundDownToIncrement` take the movement and leave out weights it cannot use. A set for a box movement can carry `boxHeight`. Its result carries the height actually used: the prescribed one unless the athlete says otherwise. `roundDownToIncrement` never rounds up and says why when nothing fits.
- **Sensitive** profile fields are `SENSITIVE_PROFILE_FIELDS` (goals, restrictions, preferences, background, birth year, height and `strengthSex`). The last three are optional facts, `PERSONAL_PROFILE_FIELDS`: nothing warns when they are missing. `strengthSex` picks a published formula and is not gender; `undisclosed` is an answer. Every body metric is sensitive.
- **Background** is what the athlete says about the past: experience, earlier phases, reference lifts. It is text for the coach. Analytics never read it, so it cannot become a session, a record or evidence for a target.
- **As entered.** A metric keeps the value and unit typed. `metricInUnit` converts for display only, so switching units back shows the original.
- **Corrections** add revisions under one `id`; `voided` removes the entry. `resolveEffectiveMetrics` takes an `asOf` instant, `latestBodyWeight` also a local date.
- There are no photo or wearable fields, and unknown fields are errors.
