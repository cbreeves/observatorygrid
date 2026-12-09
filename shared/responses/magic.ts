// SPDX-License-Identifier: Apache-2.0
// DSLR raw and AVI files are recognized by extension and magic bytes only (docs/design/request-responses.md §3;
// frame-analysis.md §3 converts them). Never throws on bad bytes.
import { readError, type ReadError } from './header.ts';

export const RAW_EXTENSIONS = ['.cr2', '.cr3', '.nef', '.arw', '.dng', '.orf', '.raf'] as const;
export type RawExtension = (typeof RAW_EXTENSIONS)[number];
/** Bytes a caller should read from the start of the file for `checkMagic`. */
export const MAGIC_BYTES = 16;

export type MagicInspection = { ok: true; format: 'raw' | 'avi'; kind: string } | ReadError;

const ascii = (bytes: Uint8Array, offset: number, text: string) => {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  return true;
};
const tiff = (b: Uint8Array) => ascii(b, 0, 'II*\0') || ascii(b, 0, 'MM\0*');

/** Magic-byte tests per extension. */
const TESTS: Record<RawExtension | '.avi', (b: Uint8Array) => boolean> = {
  '.cr2': (b) => ascii(b, 0, 'II*\0') && ascii(b, 8, 'CR\u0002'),
  '.cr3': (b) => ascii(b, 4, 'ftypcrx '),
  '.nef': tiff,
  '.arw': tiff,
  '.dng': tiff,
  '.orf': (b) => ascii(b, 0, 'IIRO') || ascii(b, 0, 'IIRS') || ascii(b, 0, 'MMOR') || tiff(b),
  '.raf': (b) => ascii(b, 0, 'FUJIFILMCCD-RAW'),
  '.avi': (b) => ascii(b, 0, 'RIFF') && ascii(b, 8, 'AVI '),
};

/** Whether the first bytes of a file match its raw or AVI extension (lower-case, with the dot). */
export function checkMagic(extension: string, head: Uint8Array): MagicInspection {
  const ext = extension.toLowerCase();
  const test = (TESTS as Record<string, ((b: Uint8Array) => boolean) | undefined>)[ext];
  if (!test) return readError('unknown-extension', 'This extension is not a raw or AVI format.');
  if (!test(head)) return readError('format-mismatch', `This file's contents don't look like a ${ext.slice(1).toUpperCase()} file.`);
  return { ok: true, format: ext === '.avi' ? 'avi' : 'raw', kind: ext.slice(1) };
}
