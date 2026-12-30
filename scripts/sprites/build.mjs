/**
 * Regenerates app/public/sprites/*.png from the parametric art in packages/animations.
 * Uses only what the repo already installs: Vite (to load the TSX), React's static renderer,
 * the Playwright Chromium (to rasterize) and node:zlib (to write indexed PNGs).
 *
 *   node scripts/sprites/build.mjs [clip-id ...]
 */
/* global document */
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { encodeIndexedPng } from './png.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const outDir = fileURLToPath(new URL('../../app/public/sprites/', import.meta.url));

const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const browser = await chromium.launch();

try {
  const { DEFAULT_MANIFEST } = await vite.ssrLoadModule('/packages/animations/src/clips.ts');
  const { Frame, ART_IDS } = await vite.ssrLoadModule('/packages/animations/src/art/frames.tsx');
  const { VIEW_BOX } = await vite.ssrLoadModule('/packages/animations/src/art/SparkPose.tsx');
  const wanted = process.argv.slice(2);
  // Clips without art here are hand-made: their committed PNG is left alone.
  const clips = DEFAULT_MANIFEST.clips.filter(
    (clip) => ART_IDS.includes(clip.id) && (!wanted.length || wanted.includes(clip.id)),
  );
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await mkdir(outDir, { recursive: true });

  let total = 0;
  for (const { id, frames, atlas } of clips) {
    const { frameWidth, frameHeight, columns } = atlas;
    const width = frameWidth * columns;
    const height = frameHeight * Math.ceil(frames / columns);
    const cells = Array.from({ length: frames }, (_, frame) =>
      h(
        'svg',
        { key: frame, viewBox: VIEW_BOX, width: frameWidth, height: frameHeight, style: { display: 'block' } },
        h(Frame, { clipId: id, frame }),
      ),
    );
    await page.setViewportSize({ width, height });
    await page.setContent(
      `<body style="margin:0;background:transparent;display:grid;grid-template-columns:repeat(${columns},${frameWidth}px)">` +
        `${renderToStaticMarkup(cells)}</body>`,
    );
    const shot = await page.screenshot({ omitBackground: true });
    const rgba = await page.evaluate(async (data) => {
      const image = new globalThis.Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let binary = '';
      for (let i = 0; i < pixels.length; i += 0x8000) {
        binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
      }
      return globalThis.btoa(binary);
    }, shot.toString('base64'));
    const png = encodeIndexedPng(Buffer.from(rgba, 'base64'), width, height);
    await writeFile(`${outDir}${id}.png`, png);
    total += png.length;
    console.log(`${id}: ${frames} frames, ${width}x${height}, ${(png.length / 1024).toFixed(1)} KB`);
  }
  console.log(`total ${(total / 1024).toFixed(1)} KB in ${clips.length} atlases`);
} finally {
  await browser.close();
  await vite.close();
}
