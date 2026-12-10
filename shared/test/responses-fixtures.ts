// SPDX-License-Identifier: Apache-2.0
// Small synthetic files for the shared/responses tests, built in code (no real observation files: CLAUDE.md rule 7).

/** Values that must never appear in any reader's output. */
export const SECRET_LAT = '51.4779123';
export const SECRET_LON = '-0.0014456';
export const SECRET_NAME = 'Zebulon Quixwright';

const enc = new TextEncoder();

export const concat = (...parts: Uint8Array[]): Uint8Array => concatAll(parts);

export function concatAll(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ------------------------------------------------------------ FITS

export type Card = [keyword: string, value: string | number | boolean] | [keyword: string];

/** One 80-character card: strings quoted, numbers right-aligned to column 30, logicals T/F. */
export function card([keyword, value]: Card): string {
  if (value === undefined) return keyword.padEnd(80);
  const v = typeof value === 'string' ? `'${value.replace(/'/g, "''").padEnd(8)}'`
    : typeof value === 'boolean' ? (value ? 'T' : 'F').padStart(20) : String(value).padStart(20);
  return `${keyword.padEnd(8)}= ${v}`.padEnd(80).slice(0, 80);
}

/** A header (cards, then END unless `end` is false), padded with spaces to 2880-byte blocks. */
export function fitsHeader(cards: Card[], end = true): Uint8Array {
  let text = cards.map(card).join('');
  if (end) text += 'END'.padEnd(80);
  const padded = Math.ceil(text.length / 2880) * 2880 || 2880;
  return enc.encode(text.padEnd(padded));
}

export const zeros = (n: number) => new Uint8Array(Math.max(0, n));

/** A small 16-bit image FITS with the given extra cards. */
export function simpleFits(extra: Card[], width = 4, height = 3): Uint8Array {
  const header = fitsHeader([
    ['SIMPLE', true], ['BITPIX', 16], ['NAXIS', 2], ['NAXIS1', width], ['NAXIS2', height], ...extra,
  ]);
  return concat(header, zeros(Math.ceil((width * height * 2) / 2880) * 2880));
}

/** A `.fz`-style file: an empty primary HDU, then a BINTABLE with `ZIMAGE = T`. */
export function fzFits(primaryExtra: Card[], extensionExtra: Card[]): Uint8Array {
  const primary = fitsHeader([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0], ['EXTEND', true], ...primaryExtra]);
  const ext = fitsHeader([
    ['XTENSION', 'BINTABLE'], ['BITPIX', 8], ['NAXIS', 2], ['NAXIS1', 8], ['NAXIS2', 3], ['PCOUNT', 0], ['GCOUNT', 1],
    ['TFIELDS', 1], ['ZIMAGE', true], ['ZBITPIX', 16], ['ZNAXIS', 2], ['ZNAXIS1', 640], ['ZNAXIS2', 480],
    ...extensionExtra,
  ]);
  return concat(primary, ext, zeros(2880));
}

// ------------------------------------------------------------ XISF

export function xisf(xml: string, declaredLength?: number): Uint8Array {
  const body = enc.encode(xml);
  const pre = new Uint8Array(16);
  pre.set(enc.encode('XISF0100'));
  new DataView(pre.buffer).setUint32(8, declaredLength ?? body.length, true);
  return concat(pre, body);
}

export const xisfDoc = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<xisf version="1.0" xmlns="http://www.pixinsight.com/xisf"><!-- test -->` +
  `<Image geometry="1024:768:1" sampleFormat="UInt16" imageType="Dark" location="attachment:4096:1572864">${inner}</Image></xisf>`;

// ------------------------------------------------------------ SER

export interface SerOptions {
  colorId?: number; width?: number; height?: number; depth?: number; frames?: number; observer?: string;
  utcTicks?: bigint; trailer?: boolean;
}

export function ser(o: SerOptions = {}): Uint8Array {
  const { colorId = 0, width = 4, height = 2, depth = 8, frames = 3, observer = '', utcTicks = 0n, trailer = false } = o;
  const h = new Uint8Array(178);
  const v = new DataView(h.buffer);
  h.set(enc.encode('LUCAM-RECORDER'));
  v.setInt32(14, 0, true);
  v.setInt32(18, colorId, true);
  v.setInt32(22, 0, true);
  v.setInt32(26, width, true);
  v.setInt32(30, height, true);
  v.setInt32(34, depth, true);
  v.setInt32(38, frames, true);
  h.set(enc.encode(observer.slice(0, 40)), 42);
  h.set(enc.encode('Test camera'), 82);
  v.setBigInt64(162, utcTicks, true);
  v.setBigInt64(170, utcTicks, true);
  const planes = colorId >= 100 ? 3 : 1;
  const data = zeros(width * height * planes * (depth > 8 ? 2 : 1) * frames);
  return concat(h, data, trailer ? zeros(8 * frames) : new Uint8Array(0));
}

/** .NET ticks for an ISO instant. */
export const ticks = (iso: string) => BigInt(Date.parse(iso)) * 10_000n + 621_355_968_000_000_000n;

// ------------------------------------------------------------ zip

export interface ZipEntrySpec {
  name: string;
  compressed?: number;
  uncompressed?: number;
  method?: number;
}

export interface ZipOptions {
  comment?: string;
  zip64?: boolean;
  /** Overrides the declared entry count. */
  declared?: number;
  disk?: number;
}

/**
 * A zip with tiny local records (their contents are never read) and a real central directory. Sizes are only
 * declared, so a "bomb" costs nothing to build.
 */
export function zip(entries: ZipEntrySpec[], o: ZipOptions = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const local = new Uint8Array(30 + name.length);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    local.set(name, 30);
    offsets.push(offset);
    parts.push(local);
    offset += local.length;
  }
  const cdStart = offset;
  for (const [i, e] of entries.entries()) {
    const name = enc.encode(e.name);
    const extra = o.zip64 ? new Uint8Array(4 + 24) : new Uint8Array(0);
    if (o.zip64) {
      const xv = new DataView(extra.buffer);
      xv.setUint16(0, 0x0001, true);
      xv.setUint16(2, 24, true);
      xv.setBigUint64(4, BigInt(e.uncompressed ?? 0), true);
      xv.setBigUint64(12, BigInt(e.compressed ?? 0), true);
      xv.setBigUint64(20, BigInt(offsets[i]!), true);
    }
    const c = new Uint8Array(46 + name.length + extra.length);
    const v = new DataView(c.buffer);
    v.setUint32(0, 0x02014b50, true);
    v.setUint16(10, e.method ?? 8, true);
    v.setUint32(20, o.zip64 ? 0xffffffff : (e.compressed ?? 0), true);
    v.setUint32(24, o.zip64 ? 0xffffffff : (e.uncompressed ?? 0), true);
    v.setUint16(28, name.length, true);
    v.setUint16(30, extra.length, true);
    v.setUint32(42, o.zip64 ? 0xffffffff : offsets[i]!, true);
    c.set(name, 46);
    c.set(extra, 46 + name.length);
    parts.push(c);
    offset += c.length;
  }
  const cdSize = offset - cdStart;
  const count = o.declared ?? entries.length;
  if (o.zip64) {
    const rec = new Uint8Array(56);
    const rv = new DataView(rec.buffer);
    rv.setUint32(0, 0x06064b50, true);
    rv.setBigUint64(4, 44n, true);
    rv.setBigUint64(24, BigInt(count), true);
    rv.setBigUint64(32, BigInt(count), true);
    rv.setBigUint64(40, BigInt(cdSize), true);
    rv.setBigUint64(48, BigInt(cdStart), true);
    const loc = new Uint8Array(20);
    const lv = new DataView(loc.buffer);
    lv.setUint32(0, 0x07064b50, true);
    lv.setBigUint64(8, BigInt(offset), true);
    lv.setUint32(16, 1, true);
    parts.push(rec, loc);
  }
  const comment = enc.encode(o.comment ?? '');
  const eocd = new Uint8Array(22 + comment.length);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, o.disk ?? 0, true);
  ev.setUint16(8, o.zip64 ? 0xffff : Math.min(count, 0xffff), true);
  ev.setUint16(10, o.zip64 ? 0xffff : Math.min(count, 0xffff), true);
  ev.setUint32(12, o.zip64 ? 0xffffffff : cdSize, true);
  ev.setUint32(16, o.zip64 ? 0xffffffff : cdStart, true);
  ev.setUint16(20, comment.length, true);
  eocd.set(comment, 22);
  parts.push(eocd);
  return concatAll(parts);
}

// ------------------------------------------------------------ random bytes

/** mulberry32: a small seeded PRNG, so fuzz failures reproduce. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomBytes(rand: () => number, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(rand() * 256);
  return out;
}
