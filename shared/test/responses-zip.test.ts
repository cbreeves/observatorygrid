// SPDX-License-Identifier: Apache-2.0
// Zip directory reader (shared/responses/zip.ts) on synthetic zips: comments, Zip64, bomb-like ratios, unsafe
// paths, executables, too many entries, damaged and split archives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesReader, entryFlags, inspectFile, inspectZip, listZip, summarizeZip, ZIP_MAX_ENTRIES, zipTailRange } from '../responses/index.ts';
import { concat, zip, zeros } from './responses-fixtures.ts';

const list = (bytes: Uint8Array) => listZip(bytes, bytes.length);

test('lists entries with names, sizes and methods; a comment before the end is handled', () => {
  for (const comment of ['', 'archive made by test', 'PK\u0005\u0006 looks like a signature'.padEnd(2000, 'x')]) {
    const r = list(zip([
      { name: 'lights/M57_R_001.fits', compressed: 1000, uncompressed: 2000 },
      { name: 'darks/', compressed: 0, uncompressed: 0, method: 0 },
      { name: 'notes.txt', compressed: 10, uncompressed: 10, method: 0 },
    ], { comment }));
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.zip64, false);
    assert.equal(r.declaredEntries, 3);
    assert.deepEqual(r.entries.map((e) => [e.name, e.compressedBytes, e.uncompressedBytes, e.method, e.directory]), [
      ['lights/M57_R_001.fits', 1000, 2000, 8, false], ['darks/', 0, 0, 0, true], ['notes.txt', 10, 10, 0, false],
    ]);
    assert.equal(r.compressedBytes, 1010);
    assert.equal(r.uncompressedBytes, 2010);
    assert.deepEqual(r.flags, []);
  }
});

test('Zip64: counts, offsets and 64-bit sizes come from the Zip64 records', () => {
  const big = 6 * 1024 ** 3;
  const r = list(zip([{ name: 'video.ser', compressed: big, uncompressed: big }, { name: 'b.fits', compressed: 5, uncompressed: 9 }], { zip64: true }));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.zip64, true);
  assert.equal(r.entries[0]!.uncompressedBytes, big);
  assert.equal(r.entries[1]!.compressedBytes, 5);
  assert.deepEqual(r.flags, []);
});

test('bomb-like ratios are flagged per entry and for the archive', () => {
  const r = list(zip([
    { name: 'a.fits', compressed: 1000, uncompressed: 100_000 },
    { name: 'bomb.fits', compressed: 1000, uncompressed: 100_001 },
    { name: 'nothing.fits', compressed: 0, uncompressed: 5 },
  ]));
  assert.ok(r.ok);
  assert.deepEqual(r.entries.map((e) => e.flags), [[], ['high-ratio'], ['high-ratio']]);
  assert.deepEqual(r.flags, ['high-ratio']);
  const one = list(zip([{ name: 'x.fits', compressed: 1, uncompressed: 101 }]));
  assert.ok(one.ok && one.flags.includes('high-ratio'));
});

test('executables, absolute and .. paths are flagged', () => {
  assert.deepEqual(entryFlags('bin/run.EXE', 1, 1), ['executable']);
  assert.deepEqual(entryFlags('run.exe. ', 1, 1), ['executable']);
  assert.deepEqual(entryFlags('Tool.app/Contents/MacOS/tool', 1, 1), ['executable']);
  assert.deepEqual(entryFlags('script.sh', 1, 1), ['executable']);
  assert.deepEqual(entryFlags('data.js.fits', 1, 1), []);
  assert.deepEqual(entryFlags('../etc/passwd', 1, 1), ['unsafe-path']);
  assert.deepEqual(entryFlags('lights/../../x.fits', 1, 1), ['unsafe-path']);
  assert.deepEqual(entryFlags('..\\x.fits', 1, 1), ['unsafe-path']);
  assert.deepEqual(entryFlags('/abs/x.fits', 1, 1), ['unsafe-path']);
  assert.deepEqual(entryFlags('C:\\x.fits', 1, 1), ['unsafe-path']);
  assert.deepEqual(entryFlags('a..b/x.fits', 1, 1), []);
  const r = list(zip([{ name: '../evil.bat', compressed: 1, uncompressed: 1 }]));
  assert.ok(r.ok);
  assert.deepEqual(r.flags.sort(), ['executable', 'unsafe-path']);
  assert.deepEqual(summarizeZip(r).flagged, [{ name: '../evil.bat', flags: ['executable', 'unsafe-path'] }]);
});

test('more than 100 000 entries: the first 100 000 are listed and the archive is flagged', () => {
  const entries = Array.from({ length: ZIP_MAX_ENTRIES + 1 }, (_, i) => ({ name: `${i}`, compressed: 1, uncompressed: 1 }));
  const r = list(zip(entries, { zip64: true }));
  assert.ok(r.ok, JSON.stringify(r).slice(0, 200));
  assert.equal(r.declaredEntries, ZIP_MAX_ENTRIES + 1);
  assert.equal(r.entries.length, ZIP_MAX_ENTRIES);
  assert.deepEqual(r.flags, ['too-many-entries']);
});

test('a directory larger than the tail, damaged directories, split zips and non-zips are structured errors', async () => {
  const bytes = zip([{ name: 'a.fits', compressed: 1, uncompressed: 1 }, { name: 'b.fits', compressed: 1, uncompressed: 1 }]);
  const tail = bytes.subarray(bytes.length - 60);
  const r1 = listZip(tail, bytes.length);
  assert.ok(!r1.ok && r1.code === 'directory-too-large', JSON.stringify(r1));

  const damaged = bytes.slice();
  const cd = damaged.length - 22 - 2 * (46 + 6);
  damaged[cd] = 0;
  const r2 = list(damaged);
  assert.ok(!r2.ok && r2.code === 'corrupt');

  const r3 = list(zip([{ name: 'a' }], { declared: 5 }));
  assert.ok(!r3.ok && r3.code === 'corrupt');

  const r4 = list(zip([{ name: 'a' }], { disk: 1 }));
  assert.ok(!r4.ok && r4.code === 'multi-disk');

  const r5 = list(concat(new TextEncoder().encode('just text'), zeros(100)));
  assert.ok(!r5.ok && r5.code === 'not-zip');
  assert.ok(!list(new Uint8Array(10)).ok);
  assert.ok(!listZip(bytes, bytes.length - 1).ok);

  // The Zip64 marker without a Zip64 record.
  const fake = zip([{ name: 'a' }]);
  new DataView(fake.buffer).setUint32(fake.length - 6, 0xffffffff, true);
  const r6 = list(fake);
  assert.ok(!r6.ok && r6.code === 'corrupt');

  const inspected = await inspectFile(bytesReader(damaged), damaged.length, '.zip');
  assert.equal(inspected.status, 'error');
});

test('reads only the tail through the range reader', async () => {
  const bytes = zip([{ name: 'a.fits', compressed: 3, uncompressed: 4 }], { comment: 'x'.repeat(100) });
  const reads: [number, number][] = [];
  const r = await inspectZip(async (o, l) => { reads.push([o, l]); return bytesReader(bytes)(o, l); }, bytes.length);
  assert.ok(r.ok);
  assert.deepEqual(reads, [[0, bytes.length]]);
  assert.deepEqual(zipTailRange(20 * 1024 * 1024), { offset: 12 * 1024 * 1024, length: 8 * 1024 * 1024 });
});

test('self-extracting zips: data prepended before the zip is skipped by re-basing the directory offsets', async () => {
  // A stub program before an ordinary zip, as self-extractors write it: the zip's offsets count from its own start.
  const stub = concat(new TextEncoder().encode('MZ'), zeros(5000));
  const entries = [{ name: 'lights/a.fits', compressed: 1000, uncompressed: 2000 }, { name: 'notes.txt', compressed: 10, uncompressed: 10, method: 0 }];
  for (const options of [{}, { comment: 'self-extracting' }, { zip64: true }]) {
    const sfx = concat(stub, zip(entries, options));
    const r = list(sfx);
    assert.ok(r.ok, `${JSON.stringify(options)}: ${JSON.stringify(r)}`);
    assert.equal(r.zip64, 'zip64' in options);
    assert.deepEqual(r.entries.map((e) => [e.name, e.compressedBytes, e.uncompressedBytes]), [['lights/a.fits', 1000, 2000], ['notes.txt', 10, 10]]);
  }
  // A stub larger than the tail that is read: the directory is still found from the end.
  const big = concat(zeros(9 * 1024 * 1024), zip(entries));
  const r = await inspectZip(bytesReader(big), big.length);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.declaredEntries, 2);
  // An executable inside is still flagged.
  const evil = list(concat(stub, zip([{ name: 'run.exe', compressed: 1, uncompressed: 1 }])));
  assert.ok(evil.ok && evil.flags.includes('executable'));
  // A damaged directory after a stub is still corrupt, not mistaken for another place.
  const damaged = concat(stub, zip(entries));
  damaged[damaged.length - 22 - (46 + 13) - (46 + 9)] = 0;
  const bad = list(damaged);
  assert.ok(!bad.ok && bad.code === 'corrupt', JSON.stringify(bad));
});
