// png-squeeze: squeeze a stored RGBA PNG into the smallest lossless PNG.
// Node 22, stdlib only. Reads /input/<id>/image.png, writes /output/<id>/image.png
// for the 8 instances i001..i008, in one run.
// Deterministic: no clock, no randomness, no environment reads. Every choice is a
// fixed function of the input bytes, so two runs write identical bytes.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants as zlibConstants, deflateSync, inflateSync } from 'node:zlib';

const IDS = ['i001', 'i002', 'i003', 'i004', 'i005', 'i006', 'i007', 'i008'];

/* ------------------------------------------------------------------ */
/* CRC-32 (ISO 3309, PNG's)                                            */
/* ------------------------------------------------------------------ */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ------------------------------------------------------------------ */
/* PNG decoding: any 8-bit non-interlaced PNG of colour type 0/2/3/4/6 */
/* ------------------------------------------------------------------ */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decodePng(bytes) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error('bad PNG signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = 0;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      colourType = data[9];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) {
      samples.set(raw.subarray(src, src + stride), o);
    } else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) {
        samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
      }
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  // Expand to RGBA.
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) {
    rgba.set(samples);
  } else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s];
      rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    const lut = new Uint8Array(entries * 4);
    for (let e = 0; e < entries; e++) {
      lut[e * 4] = palette[e * 3];
      lut[e * 4 + 1] = palette[e * 3 + 1];
      lut[e * 4 + 2] = palette[e * 3 + 2];
      lut[e * 4 + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = lut[e * 4];
      rgba[d + 1] = lut[e * 4 + 1];
      rgba[d + 2] = lut[e * 4 + 2];
      rgba[d + 3] = lut[e * 4 + 3];
    }
  }
  return { width, height, rgba };
}

/* ------------------------------------------------------------------ */
/* Filtering                                                             */
/* ------------------------------------------------------------------ */
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}

function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

// Filter the whole image. choose: 0..4 fixed type, or 5 = per-row minimum signed sum.
function filterImage(samples, width, height, bpp, choose) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = [];
  for (let t = 0; t < 5; t++) trial.push(new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const dst = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    if (choose === 5) {
      let best = Infinity;
      let type = 0;
      for (let t = 0; t < 5; t++) {
        filterRow(t, cur, prev, bpp, trial[t]);
        const s = signedSum(trial[t]);
        if (s < best) {
          best = s;
          type = t;
        }
      }
      dst.set(trial[type]);
      raw[y * (stride + 1)] = type;
    } else {
      filterRow(choose, cur, prev, bpp, dst);
      raw[y * (stride + 1)] = choose;
    }
  }
  return raw;
}

/* ------------------------------------------------------------------ */
/* PNG writing                                                           */
/* ------------------------------------------------------------------ */
function makeChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out, 4, 8 + data.length), 8 + data.length);
  return out;
}

function assemblePng(width, height, colourType, palette, trns, idat) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), makeChunk('IHDR', ihdr)];
  if (palette !== null) parts.push(makeChunk('PLTE', palette));
  if (trns !== null) parts.push(makeChunk('tRNS', trns));
  parts.push(makeChunk('IDAT', idat));
  parts.push(makeChunk('IEND', new Uint8Array(0)));
  return Buffer.concat(parts);
}

/* ------------------------------------------------------------------ */
/* Representation choice                                                 */
/* ------------------------------------------------------------------ */
function analyze(rgba) {
  const n = rgba.length / 4;
  const seen = new Map();
  let tooMany = false;
  let grey = true;
  let opaque = true;
  let alphaOnly01 = true;
  let transRgb = -1;
  let transRgbOk = true;
  let transGrey = -1;
  let transGreyOk = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) {
      opaque = false;
      if (a !== 0) {
        alphaOnly01 = false;
      } else {
        const rgb = (r << 16) | (g << 8) | b;
        if (transRgb === -1) transRgb = rgb;
        else if (transRgb !== rgb) transRgbOk = false;
        if (transGrey === -1) transGrey = r;
        else if (transGrey !== r) transGreyOk = false;
      }
    }
    if (!tooMany) {
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      if (!seen.has(key)) {
        seen.set(key, seen.size);
        if (seen.size > 256) tooMany = true;
      }
    }
  }
  return { n, seen, tooMany, grey, opaque, alphaOnly01, transRgb, transRgbOk, transGrey, transGreyOk };
}

// Build the samples (and PLTE/tRNS when needed) of the cheapest representation.
function chooseRepresentation(rgba, width, height) {
  const info = analyze(rgba);
  const n = info.n;
  if (info.grey && info.opaque) {
    // Colour type 0: one grey byte per pixel.
    const samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
    return { colourType: 0, samples, bpp: 1, palette: null, trns: null };
  }
  if (info.grey && info.alphaOnly01 && info.transGreyOk) {
    // Colour type 0 + tRNS: transparent pixels all share one grey value.
    const samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
    const trns = new Uint8Array([0, info.transGrey]);
    return { colourType: 0, samples, bpp: 1, palette: null, trns };
  }
  if (info.grey) {
    // Colour type 4: grey + alpha.
    const samples = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) {
      samples[i * 2] = rgba[i * 4];
      samples[i * 2 + 1] = rgba[i * 4 + 3];
    }
    return { colourType: 4, samples, bpp: 2, palette: null, trns: null };
  }
  if (!info.tooMany) {
    // Colour type 3: palette, indices in first-occurrence order, then reordered
    // by descending frequency (ties keep first occurrence) so the most common
    // colours take the lowest indices, which Huffman-codes best.
    const entries = info.seen.size;
    const palette = new Uint8Array(entries * 3);
    const alphas = new Uint8Array(entries);
    for (const [key, idx] of info.seen) {
      palette[idx * 3] = (key >>> 24) & 0xff;
      palette[idx * 3 + 1] = (key >>> 16) & 0xff;
      palette[idx * 3 + 2] = (key >>> 8) & 0xff;
      alphas[idx] = key & 0xff;
    }
    const samples = new Uint8Array(n);
    const counts = new Uint32Array(entries);
    for (let i = 0; i < n; i++) {
      const key = ((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]) >>> 0;
      const idx = info.seen.get(key);
      samples[i] = idx;
      counts[idx]++;
    }
    const order = Array.from({ length: entries }, (_, i) => i).sort((a, b) => counts[b] - counts[a] || a - b);
    let identity = true;
    for (let i = 0; i < entries; i++) if (order[i] !== i) identity = false;
    if (!identity) {
      const newPalette = new Uint8Array(entries * 3);
      const newAlphas = new Uint8Array(entries);
      const remap = new Uint8Array(entries);
      for (let ni = 0; ni < entries; ni++) {
        const oi = order[ni];
        remap[oi] = ni;
        newPalette[ni * 3] = palette[oi * 3];
        newPalette[ni * 3 + 1] = palette[oi * 3 + 1];
        newPalette[ni * 3 + 2] = palette[oi * 3 + 2];
        newAlphas[ni] = alphas[oi];
      }
      for (let i = 0; i < n; i++) samples[i] = remap[samples[i]];
      palette.set(newPalette);
      alphas.set(newAlphas);
    }
    let trns = null;
    let last = -1;
    for (let e = 0; e < entries; e++) if (alphas[e] !== 255) last = e;
    if (last >= 0) trns = alphas.subarray(0, last + 1);
    return { colourType: 3, samples, bpp: 1, palette, trns };
  }
  if (info.opaque) {
    // Colour type 2: RGB.
    const samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return { colourType: 2, samples, bpp: 3, palette: null, trns: null };
  }
  if (info.alphaOnly01 && info.transRgbOk) {
    // Colour type 2 + tRNS: transparent pixels all share one RGB value.
    const samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
    const trns = new Uint8Array([0, (info.transRgb >> 16) & 0xff, 0, (info.transRgb >> 8) & 0xff, 0, info.transRgb & 0xff]);
    return { colourType: 2, samples, bpp: 3, palette: null, trns };
  }
  // Colour type 6: RGBA.
  return { colourType: 6, samples: rgba, bpp: 4, palette: null, trns: null };
}

/* ------------------------------------------------------------------ */
/* Best compressed encoding of one representation                        */
/* ------------------------------------------------------------------ */
function bestEncoding(width, height, rep) {
  const { samples, bpp } = rep;
  const overhead = (rep.palette !== null ? 12 + rep.palette.length : 0) + (rep.trns !== null ? 12 + rep.trns.length : 0);
  const candidates = [];
  candidates.push(filterImage(samples, width, height, bpp, 5));
  candidates.push(filterImage(samples, width, height, bpp, 4));
  candidates.push(filterImage(samples, width, height, bpp, 1));
  candidates.push(filterImage(samples, width, height, bpp, 2));
  candidates.push(filterImage(samples, width, height, bpp, 3));
  candidates.push(filterImage(samples, width, height, bpp, 0));
  let bestBuf = null;
  let bestComp = null;
  let bestLen = Infinity;
  for (const buf of candidates) {
    const comp = deflateSync(buf, { level: 9 });
    if (comp.length < bestLen) {
      bestLen = comp.length;
      bestBuf = buf;
      bestComp = comp;
    }
  }
  // More zlib shapes on the winning filtered buffer.
  const extra = [
    { level: 9, strategy: zlibConstants.Z_FILTERED },
    { level: 9, memLevel: 9 },
    { level: 9, strategy: zlibConstants.Z_FILTERED, memLevel: 9 },
    { level: 9, strategy: zlibConstants.Z_RLE },
  ];
  for (const opts of extra) {
    const comp = deflateSync(bestBuf, opts);
    if (comp.length < bestLen) {
      bestLen = comp.length;
      bestComp = comp;
    }
  }
  return { idat: bestComp, total: bestLen + overhead };
}

function squeezeOne(inPath, outPath) {
  const input = readFileSync(inPath);
  const { width, height, rgba } = decodePng(new Uint8Array(input));
  const rep = chooseRepresentation(rgba, width, height);
  const best = bestEncoding(width, height, rep);
  const png = assemblePng(width, height, rep.colourType, rep.palette, rep.trns, best.idat);
  mkdirSync(outPath.slice(0, outPath.lastIndexOf('/')), { recursive: true });
  writeFileSync(outPath, png);
  return png.length;
}

for (const id of IDS) {
  squeezeOne(`/input/${id}/image.png`, `/output/${id}/image.png`);
}
