// SPDX-License-Identifier: Apache-2.0
// Inspection on arrival (docs/design/request-responses.md §6): runs the right reader for a file's extension
// through ranged reads and returns what is stored on the file item. Never throws on bad bytes (I/O errors from
// `read` propagate); never returns location or observer values.
import { inspectFits, type RangeReader } from './fits.ts';
import { inspectXisf } from './xisf.ts';
import { parseSer, SER_HEADER_BYTES } from './ser.ts';
import { ADV_HEADER_BYTES, parseAdv } from './adv.ts';
import { checkMagic, MAGIC_BYTES } from './magic.ts';
import { inspectZip, type ZipListing } from './zip.ts';
import { formatOf, type FileExtension, type Inspection, type ZipSummary } from './model.ts';
import { readError, type ReadError } from './header.ts';

export const MAX_FLAGGED_ENTRIES = 50;

export async function inspectFile(read: RangeReader, fileSize: number, extension: FileExtension): Promise<Inspection> {
  const format = formatOf(extension);
  const fail = (e: ReadError): Inspection => ({ status: 'error', format, code: e.code, message: e.message });
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return fail(readError('bad-size', 'The file size is not valid.'));
  const head = (n: number) => read(0, Math.max(0, Math.min(n, fileSize)));
  switch (format) {
    case 'fits': {
      const r = await inspectFits(read, fileSize);
      if (!r.ok) return fail(r);
      return { status: 'ok', format, properties: r.properties, hasLocation: r.hasLocation, hasObserver: r.hasObserver, compressed: r.compressed };
    }
    case 'xisf': {
      const r = await inspectXisf(read, fileSize);
      if (!r.ok) return fail(r);
      return { status: 'ok', format, properties: r.properties, hasLocation: r.hasLocation, hasObserver: r.hasObserver };
    }
    case 'ser': {
      const r = parseSer(await head(SER_HEADER_BYTES), fileSize);
      if (!r.ok) return fail(r);
      return {
        status: 'ok', format, properties: r.properties, hasLocation: r.hasLocation, hasObserver: r.hasObserver,
        frameCount: r.frameCount, timestamps: r.timestamps,
      };
    }
    case 'adv': {
      const r = parseAdv(await head(ADV_HEADER_BYTES));
      if (!r.ok) return fail(r);
      return { status: 'ok', format, properties: r.properties, hasLocation: false, hasObserver: false };
    }
    case 'raw':
    case 'avi': {
      const r = checkMagic(extension, await head(MAGIC_BYTES));
      return r.ok ? { status: 'ok', format } : fail(r);
    }
    case 'zip': {
      const r = await inspectZip(read, fileSize);
      return r.ok ? { status: 'ok', format, zip: summarizeZip(r) } : fail(r);
    }
    case 'text':
      return { status: 'ok', format };
  }
}

/** What is stored for a zip: totals, flags, and the first 50 flagged entries. */
export function summarizeZip(listing: ZipListing): ZipSummary {
  return {
    entries: listing.declaredEntries,
    compressedBytes: listing.compressedBytes,
    uncompressedBytes: listing.uncompressedBytes,
    flags: listing.flags,
    flagged: listing.entries
      .filter((e) => e.flags.length > 0)
      .slice(0, MAX_FLAGGED_ENTRIES)
      .map((e) => ({ name: e.name.slice(0, 300), flags: e.flags })),
  };
}
