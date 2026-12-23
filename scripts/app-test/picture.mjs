// ==============================================================
// Is anything drawn? — how much of a picture is lit
//
// A page can hold every word it should and still paint none of them: the
// document is right, each check of it passes, and the person sees an empty
// window. That happened on Linux. So the test looks at the screen too, by
// reading the picture it took: a PNG, taken apart here with what Node has, as
// the three systems share no tool that could do it.
// ==============================================================
import { inflateSync } from 'node:zlib';

/** The share of pixels, below the toolbar, bright enough to be text or a control: 0 to 1. */
export function lit(png, { skipTop = 0.1, bright = 90 } = {}) {
  let at = 8, width = 0, height = 0, depth = 0, kind = 0; const parts = [];
  while (at < png.length) {
    const size = png.readUInt32BE(at), name = png.toString('latin1', at + 4, at + 8), data = png.subarray(at + 8, at + 8 + size);
    if (name === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; kind = data[9]; }
    if (name === 'IDAT') parts.push(data);
    at += size + 12;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[kind], bytes = depth / 8;
  if (!channels || (bytes !== 1 && bytes !== 2)) throw new Error(`a picture of kind ${kind}, ${depth} bits, is not one this reads`);
  const raw = inflateSync(Buffer.concat(parts)), step = channels * bytes, row = width * step;
  let before = Buffer.alloc(row), count = 0, seen = 0;
  for (let y = 0; y < height; y++) {
    const how = raw[y * (row + 1)], line = Buffer.from(raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)));
    for (let x = 0; x < row; x++) {
      const a = x >= step ? line[x - step] : 0, b = before[x], c = x >= step ? before[x - step] : 0;
      let add = 0;
      if (how === 1) add = a; else if (how === 2) add = b; else if (how === 3) add = (a + b) >> 1;
      else if (how === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[x] = (line[x] + add) & 255;
    }
    if (y >= height * skipTop) for (let x = 0; x < width; x++) {
      const i = x * step, colour = channels >= 3;
      seen++; if (Math.max(line[i], colour ? line[i + bytes] : 0, colour ? line[i + 2 * bytes] : 0) >= bright) count++;
    }
    before = line;
  }
  return count / seen;
}
