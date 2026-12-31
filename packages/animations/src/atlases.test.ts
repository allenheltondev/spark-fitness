// @vitest-environment node
/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MANIFEST } from './clips';
import { validateManifest } from './manifest';
import { defaultClip } from './selection';
import { ENERGIES } from './types';

const PUBLIC = fileURLToPath(new URL('../../../app/public', import.meta.url));
const clips = DEFAULT_MANIFEST.clips;

/** Undoes PNG scanline filtering, so hand-exported art validates like generated art. */
function unfilter(data: Buffer, stride: number, height: number, bpp: number) {
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= bpp ? out[i - bpp]! : 0;
      const b = y ? out[i - stride]! : 0;
      const c = y && x >= bpp ? out[i - stride - bpp]! : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[i] = data[y * (stride + 1) + 1 + x]! + [0, a, b, (a + b) >> 1, paeth][filter]!;
    }
  }
  return out;
}

/** Reads an 8-bit, non-interlaced, indexed or RGBA PNG. */
function readPng(path: string) {
  const file = readFileSync(path);
  expect(file.subarray(1, 4).toString()).toBe('PNG');
  const chunks = new Map<string, Buffer[]>();
  for (let at = 8; at < file.length; at += 12 + file.readUInt32BE(at)) {
    const type = file.toString('ascii', at + 4, at + 8);
    chunks.set(type, [...(chunks.get(type) ?? []), file.subarray(at + 8, at + 8 + file.readUInt32BE(at))]);
  }
  const header = chunks.get('IHDR')![0]!;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [depth, colorType, , , interlace] = header.subarray(8);
  const alpha = chunks.get('tRNS')?.[0];
  expect({ depth, interlace }).toEqual({ depth: 8, interlace: 0 });
  // Only these two carry per-pixel transparency.
  expect(colorType === 6 || (colorType === 3 && alpha !== undefined), 'needs an alpha channel').toBe(true);
  const bpp = colorType === 6 ? 4 : 1;
  const pixels = unfilter(inflateSync(Buffer.concat(chunks.get('IDAT')!)), width * bpp, height, bpp);
  return {
    width,
    height,
    rgba: (x: number, y: number) => {
      const i = (y * width + x) * bpp;
      if (colorType === 6) return pixels.readUInt32BE(i);
      const entry = pixels[i]!;
      return chunks.get('PLTE')![0]!.readUIntBE(entry * 3, 3) * 256 + (alpha![entry] ?? 255);
    },
    opaque: (x: number, y: number, threshold = 8) => {
      const i = (y * width + x) * bpp;
      return (colorType === 6 ? pixels[i + 3]! : (alpha![pixels[i]!] ?? 255)) > threshold;
    },
  };
}

describe('committed sprite atlases', () => {
  it('has a valid manifest whose fallbacks resolve', () => {
    expect(validateManifest(DEFAULT_MANIFEST)).toMatchObject({ ok: true });
  });

  it('has an atlas for every clip and no strays', () => {
    const ids = clips.map((clip) => clip.id);
    expect(readdirSync(`${PUBLIC}/sprites`).sort()).toEqual(ids.map((id) => `${id}.png`).sort());
  });

  it('starts and ends the hammock glance on the sleeping frame', () => {
    const frame = (id: string, index: number) => {
      const { src, frameWidth, frameHeight, columns } = clips.find((clip) => clip.id === id)!.atlas!;
      const png = readPng(`${PUBLIC}${src}`);
      const left = (index % columns) * frameWidth;
      const top = Math.floor(index / columns) * frameHeight;
      const rgba = Buffer.alloc(frameWidth * frameHeight * 4);
      for (let y = 0; y < frameHeight; y++) {
        for (let x = 0; x < frameWidth; x++) {
          rgba.writeUInt32BE(png.rgba(left + x, top + y), (y * frameWidth + x) * 4);
        }
      }
      return rgba;
    };
    const sleeping = frame('rest-hammock', 0);
    const glance = clips.find(({ id }) => id === 'rest-hammock-side-eye')!;
    for (const index of [0, glance.frames - 1]) {
      expect(frame(glance.id, index).equals(sleeping), `frame ${index}`).toBe(true);
    }
  });

  it('gives every energy an ambient clip, and an animated clip for each moment', () => {
    for (const energy of ENERGIES) expect(defaultClip(DEFAULT_MANIFEST, energy)).toBeDefined();
    const moments = new Set(clips.map((clip) => clip.moment).filter(Boolean));
    expect([...moments].sort()).toEqual(['celebration', 'record', 'rest-day', 'sleep-tap', 'water-break']);
  });

  it.each(['ignition', 'idle', 'determined', 'ember', 'ignition-barbell'])('%s stays centred on its shoes', (name) => {
    const clip = clips.find(({ id }) => id === name)!;
    const { src, frameWidth, frameHeight, columns } = clip.atlas!;
    const png = readPng(`${PUBLIC}${src}`);
    expect(clip.frames).toBe(16);
    for (let i = 0; i < clip.frames; i++) {
      const left = (i % columns) * frameWidth;
      const top = Math.floor(i / columns) * frameHeight;
      // Exclude the translucent ground shadow. Stance width changes with the squat.
      const shoes = [];
      for (let x = 0; x < frameWidth; x++) {
        let solid = 0;
        for (let y = frameHeight - 16; y <= frameHeight - 9; y++) {
          if (png.opaque(left + x, top + y, 190)) solid++;
        }
        // Thin motion marks around the squat can extend past the shoes.
        if (solid >= 4) shoes.push(x);
      }
      expect(shoes.length).toBeGreaterThan(0);
      const centre = (shoes[0]! + shoes.at(-1)!) / 2;
      expect(Math.abs(centre - (frameWidth - 1) / 2), `frame ${i}`).toBeLessThanOrEqual(0.5);
    }
  });

  it('eases the nap back into its first breath without a jump', () => {
    const clip = clips.find(({ id }) => id === 'rest-nap')!;
    const { src, frameWidth, frameHeight, columns } = clip.atlas!;
    const png = readPng(`${PUBLIC}${src}`);
    const tips = Array.from({ length: clip.frames }, (_, i) => {
      const left = (i % columns) * frameWidth;
      const top = Math.floor(i / columns) * frameHeight;
      for (let y = 0; y < frameHeight; y++) {
        for (let x = 0; x < frameWidth; x++) {
          if (png.opaque(left + x, top + y, 190)) return y;
        }
      }
      throw new Error(`Empty nap frame ${i}`);
    });
    for (const [i, y] of tips.entries()) {
      expect(Math.abs(y - tips[(i + 1) % tips.length]!), `after frame ${i}`).toBeLessThanOrEqual(8);
    }
  });

  it('stays within the download budget', () => {
    const bytes = clips.reduce((sum, clip) => sum + statSync(`${PUBLIC}${clip.atlas!.src}`).size, 0);
    expect(bytes).toBeLessThan(1.5 * 1024 * 1024);
  });

  it.each(clips.map((clip) => [clip.id, clip] as const))('%s: frames fit, align and have alpha', (_id, clip) => {
    const { src, frameWidth, frameHeight, columns } = clip.atlas!;
    const png = readPng(`${PUBLIC}${src}`);
    expect(columns).toBeLessThanOrEqual(clip.frames);
    expect(png.width).toBe(columns * frameWidth);
    expect(png.height).toBe(Math.ceil(clip.frames / columns) * frameHeight);
    expect(clip.durationMs).toBe(Math.round((clip.frames / clip.fps) * 1000));

    for (let frame = 0; frame < clip.frames; frame++) {
      const left = (frame % columns) * frameWidth;
      const top = Math.floor(frame / columns) * frameHeight;
      const at = (x: number, y: number) => png.opaque(left + x, top + y);
      let hasSolidPixel = false;
      for (let y = 0; y < frameHeight && !hasSolidPixel; y++) {
        for (let x = 0; x < frameWidth; x++) {
          if (png.opaque(left + x, top + y, 254)) {
            hasSolidPixel = true;
            break;
          }
        }
      }
      expect(hasSolidPixel, `frame ${frame} has no fully opaque pixels`).toBe(true);
      // Nothing touches a cell's edge, so no frame is clipped or bleeds into its neighbour.
      const sides = Array.from({ length: frameHeight }, (_, y) => at(0, y) || at(frameWidth - 1, y));
      const ends = Array.from({ length: frameWidth }, (_, x) => at(x, 0) || at(x, frameHeight - 1));
      expect([...sides, ...ends].includes(true), `frame ${frame} touches its edge`).toBe(false);
      // Every frame stands on the same ground line, so the character never jumps between frames or clips.
      let floor = frameHeight - 1;
      while (floor > 0 && !Array.from({ length: frameWidth }, (_, x) => at(x, floor)).includes(true)) floor--;
      const scale = frameHeight / 264;
      expect(Math.abs(floor - 261 * scale), `frame ${frame} floor at ${floor}`).toBeLessThanOrEqual(2 * scale);
    }
  });
});
