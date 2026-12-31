# Interaction and character guide

## Today

Use the athlete's local day. Resume an unfinished session first, even across midnight, with an option to finish or leave it. Otherwise show the next scheduled workout in full. After completion show stats with a recap. On unscheduled days show stats, next workout and a resting Spark. A missed day never blocks today.

Today, Calendar, Progress and Settings are the four destinations. Hide bottom navigation during training. Plan opens the overview without resetting the timer. Let athletes move, skip or substitute work without shifting the rest of the phase.

![Training blocks](design/workout.webp)

Use midnight navy, ivory figures, orange actions and mint progress. Keep large numerals upright. Prefer 48 px tap areas. Support safe areas, text scaling, screen readers and reduced motion. Reuse RSC primitives selectively. Spark owns the shell. Mockups show direction only. Match props to actual exercises or use a neutral pose.

## Settings

A menu that fits one phone screen, then one screen for each section, so nobody scrolls past forms they did not come for. Rows show where things stand but never a private detail. Equipment folds to one line per item. Going back to the menu keeps an unsaved edit. Link to a section, such as `/settings/measurements`, not to the menu.

## Logging

Solo sets emphasize load, reps and the last comparable actual performance. Supersets keep both moves visible. Circuits prioritize the current interval, rounds and next equipment. Never infer reps from elapsed time.

![Logging and recovery](design/logging.webp)

Nailed it records the target in one tap. Adjust starts at target, allows zero reps, extra reps, load changes and optional feedback. Keep skip separate. Offer undo. Rest begins on completion where prescribed, with skip and extension. Optional Easy, Solid, Hard or Maxed feedback belongs to the previous set. No extra tap to dismiss. End with actual records and optional mood change.

Music controls stay above primary actions across blocks and rest when available. Always offer a working silent experience. Playback follows the [Spotify decision](spotify.md).

## Character direction

![Energy reference](design/energy.webp)

One four-point silhouette across five states. Chill drinks on the timer. Excited bounces. Determined is golden Grit under load. Ember has the dark face and flames. Ignition adds cracked armor. The [early exploration](design/exploration.webp) is historical. Combine Flick's silhouette, Pip's expression and Coal's grit.

Program energy per set. Keep emotion independent. In the last 15 seconds of rest preview the next intensity without demanding a start. If rest extends, reset the preview. After a record, let Spark shed his armor with a sneeze. On rest days rotate hammock, coffee and nap scenes. Tap sleeping Spark for a sleepy side-eye.

Use sprite atlases for poses, Web Animations for anchor travel and optional canvas particles. Each clip declares frames, fps, anchor, states, duration, interruptibility, weight, cooldown and fallback. Seed selection for tests. Cancel stale animations on navigation. Never cover numbers, steal taps or delay logging. Provide static poses and text cues.

## Progress

![Rest dashboard and lift detail](design/progress.webp)

Use labeled dates and units, accessible values and tappable points opening source sessions. Animate Spark reaching a new record once. Show measured and estimated totals separately. Let athletes pin a weight or rep count and inspect calculations. Optional weight and body measurements remain private. No photos, wearables, multiplayer or notifications in this release.
