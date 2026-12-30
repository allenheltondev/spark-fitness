# Sprite art handoff

The committed atlases are **placeholders**: programmatic vector frames that are aligned and on-model, so screens can be built against them. This is what a replacement needs.

## Character

Read "Character direction" in [design.md](design.md) and open [design/energy.webp](design/energy.webp). One four-point silhouette across all five energies, top point sweeping up and right. Flick's silhouette, Pip's expression, Coal's grit. Chill drinks on the timer, Excited bounces, Determined is golden Grit under load, Ember has the dark face and flames, Ignition adds cracked armor. Emotion is independent of energy. The star wears no prop unless the clip declares one.

| Colour | Use |
|---|---|
| `#ffd93d` / `#ffbe0b` | Body glow / Determined gold |
| `#ff7a1a` / `#d9480f` | Rim, limbs, flames / outlines |
| `#33202f`, `#2e1a2c` | Armor and dark face |
| `#1a0f2e` | Eyes and mouth on light bodies |
| `#fff6e0` | Ivory highlights, teeth, "Z"s |
| `#6ff2b4` / `#1f9e6e` | Mint: timer, bottle, hammock, sparkle / its outline |
| `#453a5e`, `#8a7fae`, `#c9c6e8` | Weights and bar |
| `#ffe27a`, `#ff6b5e`, `#ff5a36` | Action marks, tongue, blush |

It must read on midnight navy (about `#11153a`). Flat fills and rounded strokes. Line weights in frame pixels: body outline 5.5, hands and feet 3.3, limbs 14 outer over 9 inner, facial strokes 5, brows 6.6.

## Canvas and atlas

- Frame: **242 × 264 px**, transparent. A whole multiple (484 × 528) also works if `atlas.frameWidth/Height` are updated.
- Atlas: 4 columns, frames left to right then top to bottom, no padding or margin. Rows = ceil(frames / 4). Unused cells stay transparent.
- Anchor: bottom centre of the frame (`{ x: 0.5, y: 1 }`), at horizontal pixel 121.
- Ground line: every frame, airborne ones included, has a ground shadow (centre y 253, half-height 7) whose lowest pixel is at **y ≈ 261** (±2). This keeps clips from jumping.
- Standing size, for consistency: body about 200 px wide, feet resting on y ≈ 252, star tip near y 53.
- Nothing may touch a frame edge.
- Format: PNG, 8-bit, non-interlaced, RGBA or indexed with `tRNS`. Name `<clip-id>.png`.
- Budget: all atlases together under 1.5 MB (indexed colour helps; `scripts/sprites/png.mjs` exports an encoder).

The static SVG pose (`SparkPose`) shares this canvas (view box `-10 -40 220 240`, 1.1 px per unit). It is shown under reduced motion and when an atlas is missing, so redraw it too if the silhouette changes.

## Clips

Loops must join last frame to first. One-shots end on a resting pose. Duration is `frames / fps`.

| Clip id | Frames | fps | ms | Plays | Content |
|---|---|---|---|---|---|
| `idle` | 12 | 6 | 2000 | loop | Chill, sitting on the segmented timer: sip, lower, "ahh", blink |
| `excited` | 8 | 12 | 667 | loop | Crouch, leap, land with squash and stretch |
| `determined` | 8 | 8 | 1000 | loop | Golden Grit bracing, tremble, sweat. No prop |
| `ember` | 8 | 10 | 800 | loop | Dark face, flickering flames, embers |
| `ignition` | 8 | 12 | 667 | loop | Cracked armor and big flames, shaking |
| `lift-barbell` | 10 | 8 | 1250 | loop | Golden Grit, one barbell rep |
| `lift-dumbbell` | 10 | 8 | 1250 | loop | Golden Grit, alternating dumbbells |
| `lift-kettlebell` | 8 | 7 | 1143 | loop | Golden Grit, goblet squat |
| `water-break` | 12 | 6 | 2000 | loop | Standing: raise bottle, gulp, lower, "ahh" |
| `celebration` | 12 | 10 | 1200 | once | Jumping, arms up, confetti |
| `record-sneeze` | 16 | 8 | 2000 | once | "Ah… ah… CHOO": armor flies off, shiny Spark beneath, proud |
| `rest-hammock` | 8 | 4 | 2000 | loop | Asleep in a swaying hammock |
| `rest-coffee` | 12 | 5 | 2400 | loop | Sitting with a mug: steam, sip, content |
| `rest-nap` | 8 | 4 | 2000 | loop | Napping with pillow, blanket, nightcap |
| `rest-hammock-side-eye` | 8 | 5 | 1600 | once | Tapped: unimpressed glance. First and last frames match `rest-hammock` frame 1 |
| `rest-nap-side-eye` | 8 | 5 | 1600 | once | Same, matching `rest-nap` frame 1 |
| `rare-hiccup` | 8 | 8 | 1000 | once | Chill: hiccups up a tiny spark |
| `rare-wink` | 8 | 8 | 1000 | once | Excited: wink and fist pump |
| `rare-flex` | 8 | 8 | 1000 | once | Determined: double-bicep flex |

States, weights, cooldowns, interruptibility and fallbacks live in `DEFAULT_MANIFEST` in `packages/animations/src/clips.ts`.

## Replacing a clip

1. Save the atlas as `app/public/sprites/<clip-id>.png`.
2. If frame count, fps or frame size differ, edit that clip's entry in `clips.ts` (`durationMs` is derived).
3. Delete the clip's entry from `ART` in `packages/animations/src/art/frames.tsx`, so `node scripts/sprites/build.mjs` no longer overwrites it.
4. Validate:

```sh
npm test -w @spark/animations
E2E_PORT=5182 npm run e2e -- e2e/issue-12-sprites.spec.ts
```

Then look at the Playground (`npm run dev -w @spark/app`, `/playground`): "Sprite clips" and "All clip frames".
