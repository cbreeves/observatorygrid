// SPDX-License-Identifier: Apache-2.0
// Header readers (shared/responses: fits.ts, xisf.ts, ser.ts, adv.ts, magic.ts, inspect.ts) on synthetic files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesReader, checkMagic, FITS_MAX_HEADER_BYTES, inspectFile, inspectFits, inspectXisf, parseAdv, parseFitsHdu,
  parseSer, parseXisf, XISF_MAX_HEADER_BYTES, type FileExtension, type RangeReader,
} from '../responses/index.ts';
import {
  concat, fitsHeader, fzFits, SECRET_LAT, SECRET_LON, SECRET_NAME, ser, simpleFits, ticks, xisf, xisfDoc, zeros, zip,
} from './responses-fixtures.ts';

const enc = new TextEncoder();
const LOCATED: [string, string | number][] = [['SITELAT', Number(SECRET_LAT)], ['SITELONG', Number(SECRET_LON)], ['OBSERVER', SECRET_NAME]];

/** No secret value, in any spelling, appears in `result`. */
function assertNoSecrets(result: unknown) {
  const json = JSON.stringify(result);
  for (const s of [SECRET_LAT, SECRET_LON, SECRET_NAME, '51.4779', 'Quixwright', 'Zebulon']) {
    assert.ok(!json.includes(s), `output contains ${s}: ${json}`);
  }
}

// ------------------------------------------------------------ FITS

test('FITS: the §6 properties are read, location and observer only as present', async () => {
  const file = simpleFits([
    ['DATE-OBS', '2026-12-20T22:15:03.250'], ['EXPTIME', 120.0], ['FILTER', 'Ha'], ['IMAGETYP', 'Light Frame'],
    ['XBINNING', 2], ['YBINNING', 2], ['CCD-TEMP', -10.2], ['OBJECT', 'M 57'], ['COMMENT'], ['HISTORY'],
    ...LOCATED, ['OBSGEO-X', 3980000.5],
  ]);
  const r = await inspectFits(bytesReader(file), file.length);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.properties, {
    dateObs: '2026-12-20T22:15:03.250', exposureS: 120, filter: 'Ha', imageType: 'Light Frame', xBinning: 2,
    yBinning: 2, ccdTempC: -10.2, object: 'M 57', width: 4, height: 3, bitpix: 16,
  });
  assert.equal(r.hasLocation, true);
  assert.equal(r.hasObserver, true);
  assert.equal(r.compressed, false);
  assertNoSecrets(r);
});

test('FITS: blank location and observer cards do not count as present', async () => {
  const file = simpleFits([['OBSERVER', ''], ['SITELAT', "  "]]);
  const r = await inspectFits(bytesReader(file), file.length);
  assert.ok(r.ok);
  assert.equal(r.hasLocation, false);
  assert.equal(r.hasObserver, false);
});

test('FITS .fz: the compressed image HDU supplies geometry and fills gaps; presence from either HDU', async () => {
  const file = fzFits([['OBJECT', 'NGC 7000']], [['DATE-OBS', '2026-12-20T23:00:00'], ['EXPTIME', 300], ['OBJECT', 'ignored'], ['OBSERVER', SECRET_NAME]]);
  const r = await inspectFits(bytesReader(file), file.length);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.compressed, true);
  assert.equal(r.hdus, 2);
  assert.equal(r.properties.width, 640);
  assert.equal(r.properties.height, 480);
  assert.equal(r.properties.bitpix, 16);
  assert.equal(r.properties.object, 'NGC 7000');
  assert.equal(r.properties.exposureS, 300);
  assert.equal(r.hasObserver, true);
  assert.equal(r.hasLocation, false);
  assertNoSecrets(r);
});

test('FITS: missing END within 20 blocks, a truncated header and non-FITS bytes are structured errors', async () => {
  const many = Array.from({ length: 20 * 36 }, (_, i) => [`KEY${i % 10000}`.slice(0, 8), i] as [string, number]);
  const noEnd = fitsHeader([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0], ...many], false).subarray(0, FITS_MAX_HEADER_BYTES);
  assert.equal(parseFitsHdu(concat(noEnd, zeros(2880)), true).ok, false);
  const r1 = parseFitsHdu(noEnd, true);
  assert.ok(!r1.ok && r1.code === 'no-end', JSON.stringify(r1));

  const short = fitsHeader([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0]], false);
  const r2 = parseFitsHdu(short, true);
  assert.ok(!r2.ok && r2.code === 'truncated');
  const r3 = parseFitsHdu(simpleFits([]).subarray(0, 100), true);
  assert.ok(!r3.ok && r3.code === 'truncated');

  const r4 = parseFitsHdu(enc.encode('PK\u0003\u0004'.padEnd(2880)), true);
  assert.ok(!r4.ok && r4.code === 'not-fits');
  const r5 = parseFitsHdu(fitsHeader([['SIMPLE', false], ['NAXIS', 0]]), true);
  assert.ok(!r5.ok && r5.code === 'not-fits');
  const bad = fitsHeader([['SIMPLE', true], ['NAXIS', 0], ['OBJECT', 'x']]);
  bad[170] = 0x01;
  const r6 = parseFitsHdu(bad, true);
  assert.ok(!r6.ok && r6.code === 'bad-card');
});

test('FITS: huge NAXIS values are refused or leave the data size unknown, without reading further', async () => {
  const r1 = parseFitsHdu(fitsHeader([['SIMPLE', true], ['BITPIX', 16], ['NAXIS', 1000]]), true);
  assert.ok(!r1.ok && r1.code === 'bad-naxis');
  const r2 = parseFitsHdu(fitsHeader([['SIMPLE', true], ['BITPIX', 16], ['NAXIS', -1]]), true);
  assert.ok(!r2.ok && r2.code === 'bad-naxis');

  const huge = fitsHeader([['SIMPLE', true], ['BITPIX', -64], ['NAXIS', 3], ['NAXIS1', 1e9], ['NAXIS2', 1e9], ['NAXIS3', 1e9]]);
  const r3 = parseFitsHdu(huge, true);
  assert.ok(r3.ok);
  assert.equal(r3.hdu.dataBytes, null);
  assert.equal(r3.properties.width, 1e9);

  const reads: [number, number][] = [];
  const read: RangeReader = async (o, l) => { reads.push([o, l]); return bytesReader(huge)(o, l); };
  const r4 = await inspectFits(read, 1e15);
  assert.ok(r4.ok);
  assert.equal(r4.hdus, 1);
  assert.deepEqual(reads, [[0, FITS_MAX_HEADER_BYTES]]);
});

test('FITS: ranged reads stay within 20 blocks per HDU and two HDUs', async () => {
  const file = fzFits([], []);
  const reads: [number, number][] = [];
  const read: RangeReader = async (o, l) => { reads.push([o, l]); return bytesReader(file)(o, l); };
  const r = await inspectFits(read, file.length);
  assert.ok(r.ok);
  assert.equal(reads.length, 2);
  for (const [, l] of reads) assert.ok(l <= FITS_MAX_HEADER_BYTES);
  assert.equal(reads[1]![0], 2880);
});

// ------------------------------------------------------------ XISF

test('XISF: properties from FITSKeyword and Property elements; location and observer only as present', () => {
  const file = xisf(xisfDoc(
    `<FITSKeyword name="DATE-OBS" value="'2026-12-20T22:00:00'" comment=""/>` +
    `<FITSKeyword name="FILTER" value="'R &amp; G'" comment=""/>` +
    `<FITSKeyword name="SITELAT" value="${SECRET_LAT}" comment=""/>` +
    `<Property id="Instrument:ExposureTime" type="Float32" value="60"/>` +
    `<Property id="Instrument:Sensor:Temperature" type="Float32" value="-5.5"/>` +
    `<Property id="Observation:Object:Name" type="String">M 31</Property>` +
    `<Property id="Observation:Location:Longitude" type="Float64" value="${SECRET_LON}"/>` +
    `<Property id="Observation:Observer:Name" type="String">${SECRET_NAME}</Property>`,
  ));
  const r = parseXisf(file);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.properties, {
    dateObs: '2026-12-20T22:00:00', filter: 'R & G', exposureS: 60, ccdTempC: -5.5, object: 'M 31', imageType: 'Dark',
    width: 1024, height: 768, planes: 1,
  });
  assert.equal(r.images, 1);
  assert.equal(r.hasLocation, true);
  assert.equal(r.hasObserver, true);
  assertNoSecrets(r);
});

test('XISF: DTDs and entities are refused; size, signature and markup errors are structured', async () => {
  const dtd = parseXisf(xisf(`<?xml version="1.0"?><!DOCTYPE xisf [<!ENTITY x SYSTEM "file:///etc/passwd">]><xisf>&x;</xisf>`));
  assert.ok(!dtd.ok && dtd.code === 'doctype');
  const big = parseXisf(xisf('<xisf/>', XISF_MAX_HEADER_BYTES + 1));
  assert.ok(!big.ok && big.code === 'header-too-large');
  const short = parseXisf(xisf('<xisf/>', 500));
  assert.ok(!short.ok && short.code === 'truncated');
  const sig = parseXisf(enc.encode('XISF0200' + ' '.repeat(40)));
  assert.ok(!sig.ok && sig.code === 'not-xisf');
  const mal = parseXisf(xisf('<xisf><Image geometry="1:1:1</xisf>'));
  assert.ok(!mal.ok && mal.code === 'malformed');
  const noRoot = parseXisf(xisf('<other/>'));
  assert.ok(!noRoot.ok && noRoot.code === 'not-xisf');
  // Undeclared entities are left as written, never expanded.
  const ent = parseXisf(xisf(xisfDoc(`<FITSKeyword name="OBJECT" value="'&ext;'" comment=""/>`)));
  assert.ok(ent.ok && ent.properties.object === '&ext;');

  const file = xisf(xisfDoc(''));
  const reads: [number, number][] = [];
  const r = await inspectXisf(async (o, l) => { reads.push([o, l]); return bytesReader(file)(o, l); }, file.length);
  assert.ok(r.ok);
  assert.deepEqual(reads, [[0, 16], [16, file.length - 16]]);
});

// ------------------------------------------------------------ SER, ADV, raw, AVI

test('SER: header fields, capture time, timestamp trailer; observer only as present', () => {
  const plain = ser({ width: 640, height: 480, depth: 12, frames: 2 });
  const r1 = parseSer(plain, plain.length);
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.equal(r1.frameCount, 2);
  assert.equal(r1.pixelDepth, 12);
  assert.equal(r1.color, 'mono');
  assert.equal(r1.timestamps, false);
  assert.equal(r1.hasObserver, false);
  assert.equal(r1.startUtc, undefined);
  assert.deepEqual(r1.properties, { width: 640, height: 480 });

  const rich = ser({ colorId: 100, frames: 2, observer: SECRET_NAME, utcTicks: ticks('2026-12-20T22:00:00.500Z'), trailer: true });
  const r2 = parseSer(rich, rich.length);
  assert.ok(r2.ok);
  assert.equal(r2.color, 'rgb');
  assert.equal(r2.timestamps, true);
  assert.equal(r2.hasObserver, true);
  assert.equal(r2.startUtc, '2026-12-20T22:00:00.500Z');
  assert.equal(r2.properties.planes, 3);
  assertNoSecrets(r2);
  const noSize = parseSer(rich);
  assert.ok(noSize.ok && noSize.timestamps === null);

  const short = parseSer(rich.subarray(0, 100));
  assert.ok(!short.ok && short.code === 'truncated');
  const notSer = parseSer(enc.encode('x'.repeat(200)));
  assert.ok(!notSer.ok && notSer.code === 'not-ser');
  const badColor = parseSer(ser({ colorId: 7 }));
  assert.ok(!badColor.ok && badColor.code === 'bad-header');
  const badSize = parseSer(ser({ width: -1 }));
  assert.ok(!badSize.ok && badSize.code === 'bad-header');
});

test('ADV: magic and version 2 only', () => {
  assert.deepEqual(parseAdv(enc.encode('FSTF\u0002rest')), { ok: true, format: 'adv', version: 2, properties: {}, hasLocation: false, hasObserver: false });
  const v1 = parseAdv(enc.encode('FSTF\u0001'));
  assert.ok(!v1.ok && v1.code === 'adv-version');
  const bad = parseAdv(enc.encode('RIFF\u0002'));
  assert.ok(!bad.ok && bad.code === 'not-adv');
  assert.ok(!parseAdv(new Uint8Array(3)).ok);
});

test('raw and AVI: recognized by extension and magic bytes', () => {
  const pad = (s: string) => concat(enc.encode(s), zeros(16));
  assert.ok(checkMagic('.cr2', pad('II*\u0000\u0010\u0000\u0000\u0000CR\u0002\u0000')).ok);
  assert.ok(checkMagic('.CR3', pad('\u0000\u0000\u0000\u0018ftypcrx ')).ok);
  assert.ok(checkMagic('.nef', pad('MM\u0000*')).ok);
  assert.ok(checkMagic('.dng', pad('II*\u0000')).ok);
  assert.ok(checkMagic('.orf', pad('IIRO')).ok);
  assert.ok(checkMagic('.raf', pad('FUJIFILMCCD-RAW 0201')).ok);
  assert.deepEqual(checkMagic('.avi', pad('RIFF\u0000\u0000\u0000\u0000AVI LIST')), { ok: true, format: 'avi', kind: 'avi' });
  const mismatch = checkMagic('.cr2', pad('II*\u0000'));
  assert.ok(!mismatch.ok && mismatch.code === 'format-mismatch');
  assert.ok(!checkMagic('.avi', pad('RIFF\u0000\u0000\u0000\u0000WAVE')).ok);
  assert.ok(!checkMagic('.fits', pad('SIMPLE')).ok);
  assert.ok(!checkMagic('.raf', new Uint8Array(0)).ok);
});

// ------------------------------------------------------------ inspectFile

test('inspectFile dispatches by extension and never returns location or observer values', async () => {
  const cases: [FileExtension, Uint8Array][] = [
    ['.fits', simpleFits([...LOCATED, ['OBSGEO-B', Number(SECRET_LAT)]])],
    ['.fits.fz', fzFits(LOCATED, LOCATED)],
    ['.xisf', xisf(xisfDoc(`<FITSKeyword name="OBSERVER" value="'${SECRET_NAME}'" comment=""/><Property id="Observation:Location:Latitude" type="Float64" value="${SECRET_LAT}"/>`))],
    ['.ser', ser({ observer: SECRET_NAME })],
    ['.adv', enc.encode('FSTF\u0002')],
    ['.avi', concat(enc.encode('RIFF\u0000\u0000\u0000\u0000AVI '), zeros(8))],
    ['.zip', zip([{ name: `${SECRET_NAME}.fits`, compressed: 10, uncompressed: 20 }])],
    ['.txt', enc.encode(SECRET_NAME)],
  ];
  for (const [ext, bytes] of cases) {
    const r = await inspectFile(bytesReader(bytes), bytes.length, ext);
    assert.equal(r.status, 'ok', `${ext}: ${JSON.stringify(r)}`);
    // Zip entry names are the observer's own file names and are shown (flagged entries only); not a header value.
    if (ext !== '.zip') assertNoSecrets(r);
    if ('hasLocation' in r && ext !== '.ser' && ext !== '.adv') assert.equal(r.hasLocation, true, ext);
  }
  const wrong = await inspectFile(bytesReader(enc.encode('not a fits file'.padEnd(3000))), 3000, '.fit');
  assert.deepEqual(wrong, { status: 'error', format: 'fits', code: 'not-fits', message: 'This file does not start with a FITS header.' });
  const empty = await inspectFile(bytesReader(new Uint8Array(0)), 0, '.ser');
  assert.equal(empty.status, 'error');
});
