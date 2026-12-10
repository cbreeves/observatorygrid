// SPDX-License-Identifier: Apache-2.0
// FITS header reader (docs/design/request-responses.md §6): 2880-byte blocks of 80-character cards, read from
// byte ranges, at most 20 blocks per HDU and the first two HDUs (the second carries the image of a `.fz` tile-
// compressed file, `ZIMAGE = T`, or of a multi-extension file). Never throws on bad bytes; never returns the
// values of location or observer cards, only whether they are present.
import {
  compact, LOCATION_KEYWORDS, OBSERVER_KEYWORDS, parseCardValue, propertiesFromKeywords, readError, cleanCount,
  type CardValue, type HeaderPresence, type HeaderProperties, type ReadError,
} from './header.ts';

export const FITS_BLOCK = 2880;
export const FITS_CARD = 80;
export const FITS_MAX_HEADER_BLOCKS = 20;
/** The most bytes a reader needs per HDU header. */
export const FITS_MAX_HEADER_BYTES = FITS_BLOCK * FITS_MAX_HEADER_BLOCKS;
/** HDUs inspected: the primary and the first extension. */
export const FITS_MAX_HDUS = 2;

/** Reads `length` bytes at `offset` (fewer at the end of the file). I/O errors propagate to the caller. */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

/** A reader over bytes already in memory (tests, and small files). */
export const bytesReader = (bytes: Uint8Array): RangeReader => async (offset, length) =>
  bytes.subarray(Math.min(offset, bytes.length), Math.min(offset + length, bytes.length));

export interface FitsHdu {
  /** `XTENSION` (e.g. `IMAGE`, `BINTABLE`), or `PRIMARY`. */
  type: string;
  /** Header length, a multiple of 2880. */
  headerBytes: number;
  /** Data length padded to 2880, or `null` when the header doesn't define it sensibly (the next HDU is then unknown). */
  dataBytes: number | null;
  /** A tile-compressed image (`ZIMAGE = T`). */
  compressedImage: boolean;
  /** The image's own axes (`ZNAXIS` for a compressed image). */
  naxis: number;
}

export type FitsHduResult =
  | ({ ok: true; hdu: FitsHdu; properties: HeaderProperties } & HeaderPresence)
  | ReadError;

export type FitsInspection =
  | ({ ok: true; format: 'fits'; compressed: boolean; hdus: number; properties: HeaderProperties } & HeaderPresence)
  | ReadError;

const VALID_BITPIX = new Set([8, 16, 32, 64, -32, -64]);

/**
 * Parses one HDU header starting at `bytes[0]`. `primary` decides whether the first card must be `SIMPLE = T` or
 * `XTENSION`. Stops at `END`; more than 20 blocks without `END` is an error, as is running out of bytes first.
 */
export function parseFitsHdu(bytes: Uint8Array, primary: boolean): FitsHduResult {
  const cards = new Map<string, CardValue>();
  let hasLocation = false;
  let hasObserver = false;
  const maxCards = Math.min(FITS_MAX_HEADER_BLOCKS * FITS_BLOCK, bytes.length - (bytes.length % FITS_BLOCK)) / FITS_CARD;
  const firstCard = bytes.length >= FITS_CARD ? asciiCard(bytes, 0) : null;
  if (firstCard === null) return bytes.length >= FITS_CARD ? notFits(primary) : truncated();
  const firstValue = firstCard.slice(8, 10) === '= ' ? parseCardValue(firstCard.slice(10)) : undefined;
  const firstKeyword = firstCard.slice(0, 8).trimEnd();
  if (primary ? firstKeyword !== 'SIMPLE' || firstValue !== true : firstKeyword !== 'XTENSION' || typeof firstValue !== 'string') {
    return notFits(primary);
  }
  let endAt = -1;
  for (let c = 0; c < maxCards; c++) {
    const card = asciiCard(bytes, c * FITS_CARD);
    if (card === null) return readError('bad-card', 'The FITS header contains bytes that are not text.');
    const keyword = card.slice(0, 8).trimEnd();
    if (keyword === 'END') { endAt = c; break; }
    if (card.slice(8, 10) !== '= ' || keyword === '') continue; // COMMENT, HISTORY, blank and CONTINUE cards
    if (LOCATION_KEYWORDS.has(keyword) || OBSERVER_KEYWORDS.has(keyword)) {
      // Presence only: the value is parsed to see that it isn't blank, and dropped.
      const v = parseCardValue(card.slice(10));
      if (v !== null && v !== undefined && v !== '') {
        if (LOCATION_KEYWORDS.has(keyword)) hasLocation = true; else hasObserver = true;
      }
      continue;
    }
    if (!cards.has(keyword)) {
      const v = parseCardValue(card.slice(10));
      if (v !== undefined) cards.set(keyword, v);
    }
  }
  if (endAt < 0) {
    return bytes.length < FITS_MAX_HEADER_BYTES
      ? truncated()
      : readError('no-end', 'The FITS header has no END card in its first 20 blocks.');
  }

  const get = (k: string) => cards.get(k);
  const compressedImage = !primary && get('ZIMAGE') === true;
  const naxis = int(get(compressedImage ? 'ZNAXIS' : 'NAXIS'));
  if (naxis === undefined || naxis < 0 || naxis > 999) return readError('bad-naxis', 'The FITS header has no valid NAXIS.');
  const properties = propertiesFromKeywords(get);
  const prefix = compressedImage ? 'Z' : '';
  if (naxis >= 1) properties.width = cleanCount(get(`${prefix}NAXIS1`));
  if (naxis >= 2) properties.height = cleanCount(get(`${prefix}NAXIS2`));
  if (naxis >= 3) properties.planes = cleanCount(get(`${prefix}NAXIS3`));
  const bitpix = int(get(`${prefix}BITPIX`));
  if (bitpix !== undefined && VALID_BITPIX.has(bitpix)) properties.bitpix = bitpix;
  const type = primary ? 'PRIMARY' : String(get('XTENSION')).trim().slice(0, 20);
  return {
    ok: true,
    hdu: {
      type,
      headerBytes: Math.ceil(((endAt + 1) * FITS_CARD) / FITS_BLOCK) * FITS_BLOCK,
      dataBytes: dataSize(get),
      compressedImage,
      naxis,
    },
    properties: compact(properties),
    hasLocation,
    hasObserver,
  };
}

/**
 * Inspects a FITS file through ranged reads: the primary header, then (when the file has one) the first
 * extension's header. Properties come from the primary first; the extension fills gaps, and supplies the image
 * geometry when the primary has no image (`.fz` files and multi-extension files).
 */
export async function inspectFits(read: RangeReader, fileSize: number): Promise<FitsInspection> {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return readError('bad-size', 'The file size is not valid.');
  const first = parseFitsHdu(await read(0, Math.min(FITS_MAX_HEADER_BYTES, fileSize)), true);
  if (!first.ok) return first;
  const properties: HeaderProperties = { ...first.properties };
  let { hasLocation, hasObserver } = first;
  let compressed = false;
  let hdus = 1;
  const next = first.hdu.dataBytes === null ? null : first.hdu.headerBytes + first.hdu.dataBytes;
  if (next !== null && Number.isSafeInteger(next) && next + FITS_BLOCK <= fileSize && FITS_MAX_HDUS > 1) {
    const second = parseFitsHdu(await read(next, Math.min(FITS_MAX_HEADER_BYTES, fileSize - next)), false);
    if (second.ok) {
      hdus = 2;
      compressed = second.hdu.compressedImage;
      hasLocation ||= second.hasLocation;
      hasObserver ||= second.hasObserver;
      const keepPrimaryGeometry = first.hdu.naxis > 0 || !(second.hdu.compressedImage || second.hdu.type === 'IMAGE');
      for (const [k, v] of Object.entries(second.properties) as [keyof HeaderProperties, never][]) {
        const geometry = k === 'width' || k === 'height' || k === 'planes' || k === 'bitpix';
        if (geometry ? !keepPrimaryGeometry : properties[k] === undefined) properties[k] = v;
      }
    }
  }
  return { ok: true, format: 'fits', compressed, hdus, properties: compact(properties), hasLocation, hasObserver };
}

/** Card `offset..offset+80` as text, or `null` if it has non-printable bytes (FITS headers are ASCII 0x20–0x7E). */
function asciiCard(bytes: Uint8Array, offset: number): string | null {
  let s = '';
  for (let i = offset; i < offset + FITS_CARD; i++) {
    const b = bytes[i]!;
    if (b < 0x20 || b > 0x7e) return null;
    s += String.fromCharCode(b);
  }
  return s;
}

const truncated = () => readError('truncated', 'The FITS header ends before its END card.');

const notFits = (primary: boolean) =>
  readError('not-fits', primary ? 'This file does not start with a FITS header.' : 'The second FITS header is not an extension.');

const int = (v: CardValue | undefined) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined);

/** |BITPIX|/8 × GCOUNT × (PCOUNT + NAXIS1 × … × NAXISn), padded to 2880; `null` if undefined or unsafe. */
function dataSize(get: (k: string) => CardValue | undefined): number | null {
  const naxis = int(get('NAXIS'));
  const bitpix = int(get('BITPIX'));
  if (naxis === undefined || naxis < 0 || naxis > 999 || bitpix === undefined || !VALID_BITPIX.has(bitpix)) return null;
  if (naxis === 0) return 0;
  let product = 1n;
  for (let i = 1; i <= naxis; i++) {
    const n = int(get(`NAXIS${i}`));
    if (n === undefined || n < 0) return null;
    product *= BigInt(n);
    if (product > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  }
  const pcount = get('PCOUNT') === undefined ? 0 : int(get('PCOUNT'));
  const gcount = get('GCOUNT') === undefined ? 1 : int(get('GCOUNT'));
  if (pcount === undefined || gcount === undefined || pcount < 0 || gcount < 0) return null;
  const bytes = (BigInt(Math.abs(bitpix)) / 8n) * BigInt(gcount) * (BigInt(pcount) + product);
  const padded = ((bytes + BigInt(FITS_BLOCK - 1)) / BigInt(FITS_BLOCK)) * BigInt(FITS_BLOCK);
  return padded > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(padded);
}
