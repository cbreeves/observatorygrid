// SPDX-License-Identifier: Apache-2.0
// ADV (Astro Digital Video, IOTA occultation video) recognition: the file header's magic number and format
// version only. Frames, timestamps and status channels are read by the frame-analysis reader
// (docs/design/frame-analysis.md §3), not here. Never throws on bad bytes.
import { readError, type HeaderPresence, type HeaderProperties, type ReadError } from './header.ts';

/** The ADV magic number, 0x46545346 stored little-endian: the bytes "FSTF". */
export const ADV_MAGIC = 0x46545346;
export const ADV_HEADER_BYTES = 5;

export type AdvInspection =
  | ({ ok: true; format: 'adv'; version: number; properties: HeaderProperties } & HeaderPresence)
  | ReadError;

/** Reads the magic and version at `bytes[0]`. Version 2 is the supported one; others are an error. */
export function parseAdv(bytes: Uint8Array): AdvInspection {
  if (bytes.length < ADV_HEADER_BYTES) return readError('not-adv', 'This file is too short to be ADV.');
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  if (magic !== ADV_MAGIC) return readError('not-adv', 'This file does not start with an ADV header.');
  const version = bytes[4]!;
  if (version !== 2) return readError('adv-version', `This is ADV version ${version}; only version 2 is supported.`);
  return { ok: true, format: 'adv', version, properties: {}, hasLocation: false, hasObserver: false };
}
