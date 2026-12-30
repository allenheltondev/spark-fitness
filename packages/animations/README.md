# @spark/animations

Spark the character: static poses, sprite clips, motion control and the rules for when to show what.

## Use

```tsx
<Spark energy="determined" prop={propForExercise(exerciseId)} />
```

| Export | Purpose |
|---|---|
| `Spark`, `SparkStage`, `SparkPose` | Character, anchor travel, still pose |
| `DEFAULT_MANIFEST` | Sprite clips. `POSED_MANIFEST` moves the static SVG instead |
| `defaultClip`, `createClipSelector` | Pick a clip; seeded, weighted, with cooldowns |
| `restPreviewEnergy` | Next set's energy in the last 15 s of rest; reverses when rest is extended |
| `createCelebrationLog(athleteScope, storage?)` | `claim(recordId)` is true once per record |
| `useSleepTap(clipId)` | Tap a sleeper: side-eye, then back to sleep |
| `propForExercise` | Barbell, dumbbell, kettlebell or a neutral pose |
| `restDayScene(localDate, seed)` | Hammock, coffee or nap, stable for the day |

Clips with a `moment` (water break, celebration, record, rest day, sleep tap) play only when asked for by `clipId` or queried by moment. Atlases carry no emotion or prop beyond what the manifest declares; other requests show the static pose. Reduced motion and a missing atlas do too.

## Sprites

Illustrated PNGs in `app/public/sprites/` are the source art for those clips. The remaining placeholder atlases are rendered from `src/art/frames.tsx`, which reuses the parts of the static poses. Regenerate after changing art or clip timing:

```sh
node scripts/sprites/build.mjs            # all generated clips
node scripts/sprites/build.mjs rare-flex rest-coffee # only these
npm test -w @spark/animations             # bounds, alignment, alpha, budget
```

It needs only the installed dependencies and the Playwright Chromium. To replace the generated art, see [docs/sprites-handoff.md](../../docs/sprites-handoff.md).
