import { POSED_MANIFEST, ENERGIES, type ClipManifest } from '@spark/animations';

const FRAMES = [0, -10, -18, -10];
const frames = FRAMES.map(
  (lift, i) =>
    `<g transform="translate(${i * 100} ${lift})"><path d="M8 48C30 44 52 32 78 8C70 26 72 38 94 48C74 56 60 70 50 92C42 70 28 56 8 48Z" fill="#ffd93d" stroke="#ff7a1a" stroke-width="5"/><text x="50" y="60" font-size="18" text-anchor="middle" fill="#1a0f2e">${i + 1}</text></g>`,
).join('');

/** A numbered placeholder atlas that exercises sprite playback without depending on committed art. */
const DEMO_SRC = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120" viewBox="0 -20 400 120">${frames}</svg>`,
)}`;

export const MISSING_SRC = '/sprites/missing-atlas.png';
export const SPRITE_CLIP_ID = 'demo-sprite';

export function demoManifest(src: string = DEMO_SRC): ClipManifest {
  return {
    version: 1,
    clips: [
      ...POSED_MANIFEST.clips,
      {
        id: SPRITE_CLIP_ID,
        label: 'Demo sprite',
        atlas: { src, frameWidth: 100, frameHeight: 120, columns: 4 },
        frames: 4,
        fps: 6,
        anchor: { x: 0.5, y: 1 },
        states: [...ENERGIES],
        durationMs: 667,
        loop: true,
        interruptible: true,
        weight: 1,
        cooldownMs: 0,
        fallback: 'static',
      },
    ],
  };
}
