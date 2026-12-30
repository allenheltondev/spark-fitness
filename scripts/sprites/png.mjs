/** A small indexed-colour PNG writer: flat vector art fits 256 colours at about a third of RGBA's size. */
import { crc32, deflateSync } from 'node:zlib';

/** Median cut over the image's distinct RGBA values, weighted by how often each occurs. */
function palette(counts, size) {
  const boxes = [[...counts].map(([key, count]) => ({ rgba: unpack(key), count, key }))];
  const spread = (box) => {
    let best = { channel: 0, range: 0 };
    for (let channel = 0; channel < 4; channel++) {
      let min = 255;
      let max = 0;
      for (const { rgba } of box) {
        min = Math.min(min, rgba[channel]);
        max = Math.max(max, rgba[channel]);
      }
      if (max - min > best.range) best = { channel, range: max - min };
    }
    return best;
  };
  const measured = boxes.map((box) => ({ box, ...spread(box) }));
  while (measured.length < size) {
    let pick;
    for (const entry of measured) {
      if (entry.box.length < 2) continue;
      entry.weight ??= entry.range * Math.sqrt(entry.box.reduce((sum, c) => sum + c.count, 0));
      if (!pick || entry.weight > pick.weight) pick = entry;
    }
    if (!pick) break;
    const sorted = pick.box.sort((a, b) => a.rgba[pick.channel] - b.rgba[pick.channel] || a.key - b.key);
    let half = sorted.reduce((sum, c) => sum + c.count, 0) / 2;
    let cut = 0;
    while (cut < sorted.length - 1 && half > 0) half -= sorted[cut++].count;
    const [low, high] = [sorted.slice(0, cut), sorted.slice(cut)];
    measured.splice(measured.indexOf(pick), 1, { box: low, ...spread(low) }, { box: high, ...spread(high) });
  }
  const index = new Map();
  const colours = measured.map(({ box }, i) => {
    // The most common member keeps flat fills exact instead of averaging them with edge pixels.
    let top = box[0];
    for (const colour of box) {
      index.set(colour.key, i);
      if (colour.count > top.count) top = colour;
    }
    return top.rgba;
  });
  return { colours, index };
}

const unpack = (key) => [(key >>> 24) & 255, (key >>> 16) & 255, (key >>> 8) & 255, key & 255];

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

export function encodeIndexedPng(rgba, width, height) {
  const keys = new Uint32Array(width * height);
  const counts = new Map();
  for (let i = 0; i < keys.length; i++) {
    // All fully transparent pixels are one colour, whatever their RGB.
    const key = rgba[i * 4 + 3] === 0 ? 0 : rgba.readUInt32BE(i * 4);
    keys[i] = key;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  counts.delete(0);
  const { colours, index } = palette(counts, 255);
  const entries = [[0, 0, 0, 0], ...colours];

  // One filter byte (0, none) per scanline.
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const key = keys[y * width + x];
      raw[y * (width + 1) + 1 + x] = key === 0 ? 0 : index.get(key) + 1;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 3, 0, 0, 0], 8); // 8-bit indexed
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(entries.flatMap(([r, g, b]) => [r, g, b]))),
    chunk('tRNS', Buffer.from(entries.map(([, , , a]) => a))),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
