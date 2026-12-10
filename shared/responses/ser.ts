// SPDX-License-Identifier: Apache-2.0
// SER video header reader (docs/design/request-responses.md §6): the fixed 178-byte header of the SER format
// (Lucam Recorder; used by FireCapture, SharpCap and others). Reports frame count, size, depth, colour layout and
// whether timestamps are present; the observer field is only noted as present. Never throws on bad bytes.
import { readError, type HeaderPresence, type HeaderProperties, type ReadError } from './header.ts';

export const SER_HEADER_BYTES = 178;
const SER_FILE_ID = 'LUCAM-RECORDER';

/** SER `ColorID` values. */
const COLOR_IDS: Record<number, { name: string; planes: number }> = {
  0: { name: 'mono', planes: 1 },
  8: { name: 'bayer-rggb', planes: 1 }, 9: { name: 'bayer-grbg', planes: 1 },
  10: { name: 'bayer-gbrg', planes: 1 }, 11: { name: 'bayer-bggr', planes: 1 },
  16: { name: 'bayer-cyym', planes: 1 }, 17: { name: 'bayer-ycmy', planes: 1 },
  18: { name: 'bayer-ymcy', planes: 1 }, 19: { name: 'bayer-myyc', planes: 1 },
  100: { name: 'rgb', planes: 3 }, 101: { name: 'bgr', planes: 3 },
};

export type SerInspection =
  | ({
      ok: true;
      format: 'ser';
      frameCount: number;
      /** `mono`, `bayer-rggb`, …, `rgb`, `bgr`. */
      color: string;
      pixelDepth: number;
      /** The capture start (UTC) when the header has one. */
      startUtc?: string;
      /** A per-frame timestamp trailer follows the frames; `null` when the file size wasn't given. */
      timestamps: boolean | null;
      properties: HeaderProperties;
    } & HeaderPresence)
  | ReadError;

/** .NET ticks (100 ns) from 0001-01-01 to 1970-01-01. */
const TICKS_AT_UNIX_EPOCH = 621_355_968_000_000_000n;

/**
 * Parses the 178-byte header at `bytes[0]`. With `fileSize`, also decides whether the timestamp trailer
 * (8 bytes per frame after the image data) is present.
 */
export function parseSer(bytes: Uint8Array, fileSize?: number): SerInspection {
  if (bytes.length < SER_FILE_ID.length) return readError('not-ser', 'This file is too short to be SER.');
  for (let i = 0; i < SER_FILE_ID.length; i++) {
    if (bytes[i] !== SER_FILE_ID.charCodeAt(i)) return readError('not-ser', 'This file does not start with a SER header.');
  }
  if (bytes.length < SER_HEADER_BYTES) return readError('truncated', 'The SER header is shorter than 178 bytes.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, SER_HEADER_BYTES);
  const colorId = view.getInt32(18, true);
  const width = view.getInt32(26, true);
  const height = view.getInt32(30, true);
  const depth = view.getInt32(34, true);
  const frameCount = view.getInt32(38, true);
  const color = COLOR_IDS[colorId];
  if (!color) return readError('bad-header', 'The SER header has an unknown colour layout.');
  if (width <= 0 || height <= 0 || width > 1_000_000 || height > 1_000_000) return readError('bad-header', 'The SER header has an invalid frame size.');
  if (depth < 1 || depth > 16) return readError('bad-header', 'The SER header has an invalid pixel depth.');
  if (frameCount < 0) return readError('bad-header', 'The SER header has an invalid frame count.');

  let timestamps: boolean | null = null;
  if (fileSize !== undefined && Number.isSafeInteger(fileSize)) {
    const frameBytes = BigInt(width) * BigInt(height) * BigInt(color.planes) * BigInt(depth > 8 ? 2 : 1);
    const imageEnd = BigInt(SER_HEADER_BYTES) + frameBytes * BigInt(frameCount);
    timestamps = frameCount > 0 && BigInt(fileSize) >= imageEnd + 8n * BigInt(frameCount);
  }
  const startUtc = ticksToIso(view.getBigInt64(170, true));
  const properties: HeaderProperties = { width, height, ...(color.planes > 1 ? { planes: color.planes } : {}) };
  if (startUtc) properties.dateObs = startUtc;
  return {
    ok: true,
    format: 'ser',
    frameCount,
    color: color.name,
    pixelDepth: depth,
    ...(startUtc ? { startUtc } : {}),
    timestamps,
    properties,
    hasLocation: false,
    hasObserver: hasText(bytes, 42, 40),
  };
}

/** .NET ticks as an ISO instant, or `undefined` for 0 and values outside 1900–2200. */
function ticksToIso(ticks: bigint): string | undefined {
  if (ticks <= 0n) return undefined;
  const ms = Number((ticks - TICKS_AT_UNIX_EPOCH) / 10_000n);
  if (!Number.isFinite(ms) || ms < Date.UTC(1900, 0, 1) || ms > Date.UTC(2200, 0, 1)) return undefined;
  return new Date(ms).toISOString();
}

/** Whether a fixed-width text field has any printable, non-blank character (the text itself is not decoded). */
function hasText(bytes: Uint8Array, offset: number, length: number): boolean {
  for (let i = offset; i < offset + length; i++) {
    const b = bytes[i]!;
    if (b === 0) return false;
    if (b > 0x20 && b !== 0x7f) return true;
  }
  return false;
}
