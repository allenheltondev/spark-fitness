# Sprite art handoff

All 21 clips use illustrated, indexed PNGs. Use the original vector art in `packages/animations/src/art/SparkPose.tsx` or redraw from scratch. Render each frame on transparency at 968 × 1056 px or larger, then smoothly downsample to 242 × 264 px. Keep fills fully opaque and backgrounds fully transparent. Reserve partial alpha for antialiased edges and shadows. If indexing, reduce colours once at the end with at least 96 colours and no dithering.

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

Check the clip in `packages/animations/src/clips.ts` before exporting. All sheets use transparent cells with an 11:12 aspect ratio and a bottom-centre anchor (`{ x: 0.5, y: 1 }`).

| Sheet size | Cell size | Horizontal centre | Feet | Lowest shadow pixel |
|---|---|---|---|---|
| Full size (`sprite()`, such as `lift-dumbbell`) | 242 × 264 px | x = 121 | y ≈ 252 | y ≈ 261 (259–263) |

Include the ground shadow even in airborne frames. The alignment test scales the target floor and tolerance by `frameHeight / 264`. For a full-size cell, use a shadow centred at y = 253 with half-height 7, a body about 200 px wide and a star tip near y = 53.

Pack four columns in reading order with no gaps or margins. Leave unused cells transparent. The loader requires the grid's proportions, and `atlases.test.ts` requires its exact dimensions. For example, the 16 frames of `idle.png` form a 968 × 1056 px sheet. A sheet with other proportions triggers fallback. After an update a device can briefly pair a kept sheet with a newer app, so give a clip a new id if its number of rows changes.

- Nothing may touch a frame edge.
- Format: PNG, 8-bit, non-interlaced, RGBA or indexed with `tRNS`. Name `<clip-id>.png`.
- Budget: all atlases together under 1.5 MB (indexed colour helps; `scripts/sprites/png.mjs` exports an encoder).

The static SVG pose (`SparkPose`) shares the 11:12 aspect ratio (view box `-10 -40 220 240`). It is shown under reduced motion and when an atlas is missing, so redraw it too if the silhouette changes.

## Clips

For Idle, Determined, Ember, Ignition and the Ignition barbell press, align the midpoint between the outer shoe edges to the canvas centre within half a pixel. Measure the shoes independently of the shadow and flame tips.

Loops must join last frame to first. One-shots end on a resting pose. Duration is `frames / fps`.

| Clip id | Frames | fps | ms | Plays | Content |
|---|---|---|---|---|---|
| `idle` | 16 | 12 | 1333 | loop | Wave and blink |
| `excited` | 16 | 18 | 889 | loop | Skipping bounce |
| `determined` | 16 | 15 | 1067 | loop | Squat, strain and recover |
| `ember` | 16 | 18 | 889 | loop | Flaming boxing combination |
| `ignition` | 16 | 16 | 1000 | loop | Cracked armor, rising fists and flame burst |
| `ignition-barbell` | 16 | 14 | 1143 | loop | Ignition overhead press |
| `ember-kettlebell` | 16 | 14 | 1143 | loop | Ember kettlebell lift |
| `lift-barbell` | 10 | 12 | 833 | loop | Golden Grit, one barbell rep |
| `lift-dumbbell` | 10 | 12 | 833 | loop | Golden Grit, alternating dumbbells |
| `lift-kettlebell` | 8 | 11 | 727 | loop | Golden Grit, goblet squat |
| `water-break` | 16 | 12 | 1333 | loop | Seated sip and swallow |
| `celebration` | 16 | 16 | 1000 | once | Leap, confetti and proud landing |
| `record-sneeze` | 16 | 12 | 1333 | once | "Ah… ah… CHOO": armor flies off, shiny Spark beneath, proud |
| `rest-hammock` | 8 | 6 | 1333 | loop | Asleep in a swaying hammock |
| `rest-coffee` | 12 | 8 | 1500 | loop | Sitting with a mug: steam, sip, content |
| `rest-nap` | 20 | 8 | 2500 | loop | Dozing on a mint pillow, with four return frames to ease into the next breath |
| `rest-hammock-side-eye` | 8 | 8 | 1000 | once | Tapped: unimpressed glance. First and last frames match `rest-hammock` frame 1 |
| `rest-nap-side-eye` | 16 | 14 | 1143 | once | Sleepy glance and yawn |
| `rare-hiccup` | 8 | 12 | 667 | once | Chill: hiccups up a tiny spark |
| `rare-wink` | 8 | 12 | 667 | once | Excited: wink and fist pump |
| `rare-flex` | 8 | 12 | 667 | once | Determined: double-bicep flex |

States, weights, cooldowns, interruptibility and fallbacks live in `DEFAULT_MANIFEST` in `packages/animations/src/clips.ts`.

## Replacing a clip

1. Save the atlas as `app/public/sprites/<clip-id>.png`.
2. If frame count, fps or frame size differ, edit that clip's entry in `clips.ts` (`durationMs` is derived).
3. Validate:

```sh
npm test -w @spark/animations
E2E_PORT=5182 npm run e2e -- e2e/issue-12-sprites.spec.ts
```

Then look at the Playground (`npm run dev -w @spark/app`, `/playground`): "Sprite clips" and "All clip frames".

## Ghost racer

`app/src/ghost/GhostMark.tsx` is a placeholder: a 24 × 24 line-drawn ghost in the text colour, shown about 20 px wide on the race track and beside race notes. Replace it with art that reads at that size on midnight navy and needs no motion.
