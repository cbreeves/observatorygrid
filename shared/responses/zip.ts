// SPDX-License-Identifier: Apache-2.0
// Zip directory reader (docs/design/request-responses.md §6): finds the end-of-central-directory record (and the
// Zip64 one) in the last bytes of the file and lists the central directory's entries (name, sizes, method), without
// reading or decompressing any entry. Flags executable entries, compression ratios over 100, absolute or `..`
// paths and archives with more than 100 000 entries. Never throws on bad bytes.
// Zips with data prepended (self-extracting archives) keep offsets relative to the zip's own start: when no
// directory lies at the declared offset, the directory is looked for where it must end (right before the Zip64
// record or the end record) and the offsets are re-based by the difference.
import { readError, type ReadError } from './header.ts';
import type { RangeReader } from './fits.ts';

/** The most bytes read from the end of a zip: the EOCD records, comment and central directory must fit. */
export const ZIP_TAIL_BYTES = 8 * 1024 * 1024;
export const ZIP_MAX_ENTRIES = 100_000;
export const ZIP_MAX_RATIO = 100;
export const EXECUTABLE_EXTENSIONS = [
  '.exe', '.bat', '.cmd', '.com', '.ps1', '.sh', '.js', '.vbs', '.lnk', '.scr', '.msi', '.jar', '.app', '.dll',
] as const;

const EOCD_SIG = 0x06054b50;
const EOCD_LEN = 22;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_LOCATOR_LEN = 20;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_EOCD_LEN = 56;
const CENTRAL_SIG = 0x02014b50;
const CENTRAL_LEN = 46;
const MAX_COMMENT = 0xffff;

export type EntryFlag = 'executable' | 'high-ratio' | 'unsafe-path';
export type ArchiveFlag = 'too-many-entries' | EntryFlag;

export interface ZipEntry {
  name: string;
  compressedBytes: number;
  uncompressedBytes: number;
  /** 0 stored, 8 deflate, … */
  method: number;
  directory: boolean;
  encrypted: boolean;
  flags: EntryFlag[];
}

export interface ZipListing {
  ok: true;
  format: 'zip';
  zip64: boolean;
  /** Entries the directory declares. */
  declaredEntries: number;
  /** Listed entries (at most 100 000; `too-many-entries` is flagged beyond). */
  entries: ZipEntry[];
  compressedBytes: number;
  uncompressedBytes: number;
  /** Archive-level flags: each entry flag that occurs, and `too-many-entries`. */
  flags: ArchiveFlag[];
}

export type ZipResult = ZipListing | ReadError;

/** The byte range to read from the end of a file of `fileSize` bytes. */
export function zipTailRange(fileSize: number): { offset: number; length: number } {
  const length = Math.max(0, Math.min(ZIP_TAIL_BYTES, fileSize));
  return { offset: fileSize - length, length };
}

/** Reads the tail through `read` and lists the directory. */
export async function inspectZip(read: RangeReader, fileSize: number): Promise<ZipResult> {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return readError('bad-size', 'The file size is not valid.');
  const { offset, length } = zipTailRange(fileSize);
  return listZip(await read(offset, length), fileSize);
}

/**
 * Lists a zip's central directory from `tail`, the last `tail.length` bytes of a file of `fileSize` bytes.
 * The central directory must lie inside the tail.
 */
export function listZip(tail: Uint8Array, fileSize: number): ZipResult {
  if (!Number.isSafeInteger(fileSize) || fileSize < tail.length) return readError('bad-size', 'The file size is not valid.');
  if (tail.length < EOCD_LEN) return readError('not-zip', 'This file is too short to be a zip.');
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const base = fileSize - tail.length; // file offset of tail[0]

  const eocd = findEocd(view);
  if (eocd < 0) return readError('not-zip', 'No zip directory was found at the end of this file.');
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) {
    return readError('multi-disk', 'Split (multi-part) zips are not accepted.');
  }
  let total: number | bigint = view.getUint16(eocd + 10, true);
  let cdSize: number | bigint = view.getUint32(eocd + 12, true);
  let cdOffset: number | bigint = view.getUint32(eocd + 16, true);
  let zip64 = false;
  /** File offset where the directory must end: the Zip64 record, else the end record. */
  let directoryEnd = base + eocd;
  /** How far the offsets are shifted by prepended data, once the Zip64 record has shown it. */
  let shift = 0;

  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - ZIP64_LOCATOR_LEN;
    if (loc < 0 || view.getUint32(loc, true) !== ZIP64_LOCATOR_SIG) {
      if (total === 0xffff && cdSize !== 0xffffffff && cdOffset !== 0xffffffff) {
        // Exactly 65 535 entries in a classic zip: no Zip64 record, and none needed.
      } else return readError('corrupt', 'The zip directory points to a Zip64 record that is missing.');
    } else {
      const declaredRec = Number(view.getBigUint64(loc + 8, true));
      const isRecord = (at: number) => Number.isSafeInteger(at) && at >= 0 && at + ZIP64_EOCD_LEN <= tail.length && view.getUint32(at, true) === ZIP64_EOCD_SIG;
      let rec = declaredRec - base;
      if (!isRecord(rec)) {
        // Prepended data: the record (without extensible data) sits right before its locator.
        const rebased = loc - ZIP64_EOCD_LEN;
        if (!isRecord(rebased) || base + rebased <= declaredRec) {
          return readError('corrupt', 'The Zip64 directory record is missing or out of range.');
        }
        shift = base + rebased - declaredRec;
        rec = rebased;
      }
      zip64 = true;
      directoryEnd = base + rec;
      total = view.getBigUint64(rec + 32, true);
      cdSize = view.getBigUint64(rec + 40, true);
      cdOffset = view.getBigUint64(rec + 48, true);
    }
  }
  const declared = Number(total);
  const size = Number(cdSize);
  let cdStart = Number(cdOffset) + shift;
  /** Whether a directory of `size` bytes can start at file offset `at` inside the tail, with an entry's signature. */
  const directoryAt = (at: number) => {
    const p = at - base;
    return Number.isSafeInteger(p) && Number.isSafeInteger(size) && p >= 0 && p + size <= tail.length &&
      (size === 0 || (p + 4 <= tail.length && view.getUint32(p, true) === CENTRAL_SIG));
  };
  if (shift === 0 && !directoryAt(cdStart)) {
    const rebased = directoryEnd - size;
    if (rebased > cdStart && directoryAt(rebased)) cdStart = rebased;
  }
  const start = cdStart - base;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || cdStart + size > fileSize) {
    return readError('corrupt', 'The zip directory lies outside the file.');
  }
  if (start < 0) return readError('directory-too-large', 'The zip directory is larger than 8 MB.');
  if (start + size > tail.length) return readError('corrupt', 'The zip directory lies outside the file.');

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipEntry[] = [];
  const flags = new Set<ArchiveFlag>();
  let compressedBytes = 0;
  let uncompressedBytes = 0;
  let p = start;
  const end = start + size;
  const limit = Math.min(declared, ZIP_MAX_ENTRIES);
  while (entries.length < limit) {
    if (p + CENTRAL_LEN > end || view.getUint32(p, true) !== CENTRAL_SIG) {
      return readError('corrupt', 'The zip directory is damaged.');
    }
    const gp = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    let compressed = view.getUint32(p + 20, true);
    let uncompressed = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const next = p + CENTRAL_LEN + nameLen + extraLen + commentLen;
    if (next > end) return readError('corrupt', 'The zip directory is damaged.');
    const name = decoder.decode(tail.subarray(p + CENTRAL_LEN, p + CENTRAL_LEN + nameLen));
    if (uncompressed === 0xffffffff || compressed === 0xffffffff) {
      const z = zip64Sizes(view, p + CENTRAL_LEN + nameLen, extraLen, uncompressed === 0xffffffff, compressed === 0xffffffff);
      if (!z) return readError('corrupt', 'A Zip64 entry has no Zip64 sizes.');
      if (uncompressed === 0xffffffff) uncompressed = z.uncompressed;
      if (compressed === 0xffffffff) compressed = z.compressed;
    }
    const entry: ZipEntry = {
      name,
      compressedBytes: compressed,
      uncompressedBytes: uncompressed,
      method,
      directory: name.endsWith('/') || name.endsWith('\\'),
      encrypted: (gp & 1) === 1,
      flags: entryFlags(name, compressed, uncompressed),
    };
    for (const f of entry.flags) flags.add(f);
    entries.push(entry);
    compressedBytes += compressed;
    uncompressedBytes += uncompressed;
    p = next;
  }
  if (declared > ZIP_MAX_ENTRIES) flags.add('too-many-entries');
  if (ratio(compressedBytes, uncompressedBytes) > ZIP_MAX_RATIO) flags.add('high-ratio');
  return {
    ok: true,
    format: 'zip',
    zip64,
    declaredEntries: declared,
    entries,
    compressedBytes,
    uncompressedBytes,
    flags: [...flags],
  };
}

/** Uncompressed ÷ compressed; infinite when something expands from nothing. */
export const ratio = (compressed: number, uncompressed: number) =>
  uncompressed === 0 ? 0 : compressed === 0 ? Infinity : uncompressed / compressed;

/** The flags of one entry name and its sizes. */
export function entryFlags(name: string, compressed: number, uncompressed: number): EntryFlag[] {
  const flags: EntryFlag[] = [];
  const segments = name.split(/[\\/]/).filter((s) => s !== '');
  // Windows ignores trailing dots and spaces ("run.exe. " runs run.exe).
  const last = (segments[segments.length - 1] ?? '').replace(/[. ]+$/, '').toLowerCase();
  if (
    EXECUTABLE_EXTENSIONS.some((ext) => last.endsWith(ext)) ||
    segments.some((s) => s.replace(/[. ]+$/, '').toLowerCase().endsWith('.app'))
  ) flags.push('executable');
  if (ratio(compressed, uncompressed) > ZIP_MAX_RATIO) flags.push('high-ratio');
  if (
    /^[\\/]/.test(name) || /^[A-Za-z]:/.test(name) || name.includes('\0') ||
    name.split(/[\\/]/).some((s) => s.trim() === '..')
  ) flags.push('unsafe-path');
  return flags;
}

/** The last EOCD signature whose comment ends exactly at the end of the tail, else the last one found. */
function findEocd(view: DataView): number {
  const lowest = Math.max(0, view.byteLength - EOCD_LEN - MAX_COMMENT);
  let fallback = -1;
  for (let i = view.byteLength - EOCD_LEN; i >= lowest; i--) {
    if (view.getUint32(i, true) !== EOCD_SIG) continue;
    if (i + EOCD_LEN + view.getUint16(i + 20, true) === view.byteLength) return i;
    if (fallback < 0) fallback = i;
  }
  return fallback;
}

/** The Zip64 extra field (id 0x0001): the 8-byte sizes that were 0xFFFFFFFF in the header, in order. */
function zip64Sizes(view: DataView, start: number, length: number, wantU: boolean, wantC: boolean): { uncompressed: number; compressed: number } | null {
  let q = start;
  const end = start + length;
  while (q + 4 <= end) {
    const id = view.getUint16(q, true);
    const len = view.getUint16(q + 2, true);
    if (q + 4 + len > end) return null;
    if (id === 0x0001) {
      let r = q + 4;
      const read = () => {
        if (r + 8 > q + 4 + len) return null;
        const v = Number(view.getBigUint64(r, true));
        r += 8;
        return v;
      };
      const uncompressed = wantU ? read() : 0;
      const compressed = wantC ? read() : 0;
      if (uncompressed === null || compressed === null) return null;
      return { uncompressed, compressed };
    }
    q += 4 + len;
  }
  return null;
}
