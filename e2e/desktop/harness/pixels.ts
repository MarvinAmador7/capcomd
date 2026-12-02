// A tiny PNG reader, enough to sample a control's colour from a screenshot (8-bit RGB or RGBA, not interlaced: what
// macOS screenshots are). No image library on purpose.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export interface Png { width: number; height: number; channels: number; data: Uint8Array }

export function readPng(path: string): Png {
  const buf = readFileSync(path);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error(`${path} is not a PNG`);
  let pos = 8;
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]!; colorType = body[9]!; interlace = body[12]!; }
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (depth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) throw new Error(`unsupported PNG (depth ${depth}, colour type ${colorType}, interlace ${interlace})`);
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels]! : 0;
      const v = raw[line + x]!;
      let p = 0;
      if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * stride + x] = (v + p) & 255;
    }
  }
  return { width, height, channels, data: out };
}

export interface Rect { x: number; y: number; width: number; height: number }
export type Rgb = [number, number, number];

/** The median colour of the middle half of `r` (pixels), so a label's glyphs and a rounded edge do not count. */
export function medianColor(png: Png, r: Rect): Rgb {
  const x0 = Math.max(0, Math.round(r.x + r.width * 0.25)), x1 = Math.min(png.width, Math.round(r.x + r.width * 0.75));
  const y0 = Math.max(0, Math.round(r.y + r.height * 0.25)), y1 = Math.min(png.height, Math.round(r.y + r.height * 0.75));
  const chans: number[][] = [[], [], []];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let c = 0; c < 3; c++) chans[c]!.push(png.data[(y * png.width + x) * png.channels + c]!);
  if (!chans[0]!.length) throw new Error(`the region ${JSON.stringify(r)} is outside the ${png.width}x${png.height} screenshot`);
  const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1]!;
  return [med(chans[0]!), med(chans[1]!), med(chans[2]!)];
}

export const distance = (a: Rgb, b: Rgb): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
