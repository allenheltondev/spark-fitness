# Deterministic analytics

These are proposed v1 product rules. Keep methods versioned and validate them with synthetic fixtures. No medical inference or automatic max attempts.

## Inputs and comparisons

Resolve effective completed observations as of a supplied instant. Normalize load before comparisons and round only for display. Keep exercise variant, range of motion, loading basis and equipment comparable. Do not compare a paused bench to a standard bench or per-hand load to total. Compare the most recent equivalent block role and rep target, even across alternating weeks. Show the date. With no match show no ghost.

- Pin reps to chart the highest load at that exact count per session. Pin load to chart the most reps at that load. Show best actual singles separately. Ties retain the earliest achievement.
- For supported barbell lifts, estimate from clean challenging work sets of 2–8 reps rated Hard or Maxed. Use Epley v1, load × (1 + reps / 30). Use the highest qualifying estimate per session. A single is a measured result. Exclude warmups, discomfort, assisted reps, form breakdown and unknown effort from this series. Never add assumed reps in reserve silently.
- Example: 150 lb × 6 yields 180 lb. Correcting to 4 yields 170 lb. A skipped session is a gap, never zero. An estimate and a lifted PR are distinct.
- Projected total uses the latest qualifying bench, squat and deadlift within the selected phase. Show component dates and withhold incomplete totals. Achieved totals use actual singles under an explicit challenge window.
- Density uses eligible load × reps summed over elapsed minutes including rest, excluding explicit pauses. Show units and avoid conflating different implements. Ghost lead equals previous elapsed time minus current at the same checkpoint.

## Coaching output

Return value, unit, method and version, asOf, sample size, source IDs, exclusions and limitations. Explain missing data. Provide authorized drilldown to original sets. Match UI and MCP rounding. Keep predicted outcomes separate from observations.

For a first candidate invert Epley using requested reps plus explicitly modeled reserve, then round down to a feasible increment. Compare against prior performance across the full set count and rest. Do not claim a single-set estimate guarantees repeated sets. Flag misses, discomfort, equipment gaps and unsupported efforts for review. Return insufficient evidence instead of fabricating targets.

For later forecasting, use chronological holdouts, track error by movement and compare against carrying forward the last result. Publish probability estimates only after evaluating calibration. Report paired mood observations with denominators, never as causal findings or competitive scores.
