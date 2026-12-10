// SPDX-License-Identifier: Apache-2.0
// Fuzz-style test: every shared/responses reader, on seeded random buffers and on mutated valid files, returns a
// result (ok or a structured error) and never throws. Seeds are fixed so a failure reproduces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesReader, checkFile, checkMagic, FILE_EXTENSIONS, inspectFile, inspectFits, inspectXisf, inspectZip, listZip,
  parseAdv, parseFitsHdu, parseSer, parseXisf, type CheckContext,
} from '../responses/index.ts';
import { concat, fzFits, prng, randomBytes, ser, simpleFits, xisf, xisfDoc, zip } from './responses-fixtures.ts';

const enc = new TextEncoder();
const CTX: CheckContext = {
  request: {
    time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }] },
    requirements: [{ key: 'filters', value: { match: 'any-of', kinds: ['R'] }, strength: 'hard' }, { key: 'maxExposure', value: { s: 60 }, strength: 'hard' }],
  },
  night: { kind: 'date', date: '2026-12-20' },
};

const VALID: Uint8Array[] = [
  simpleFits([['DATE-OBS', '2026-12-20T22:00:00'], ['EXPTIME', 30], ['FILTER', 'R'], ['IMAGETYP', 'Light'], ['OBSERVER', 'x']]),
  fzFits([['OBJECT', 'M 1']], [['EXPTIME', 5]]),
  xisf(xisfDoc(`<FITSKeyword name="FILTER" value="'R'" comment=""/><Property id="Instrument:ExposureTime" type="Float32" value="1"/>`)),
  ser({ frames: 4, trailer: true }),
  enc.encode('FSTF\u0002'),
  zip([{ name: 'a/b.fits', compressed: 5, uncompressed: 50 }, { name: 'c.exe', compressed: 1, uncompressed: 1 }], { comment: 'c' }),
  zip([{ name: 'x.fits', compressed: 5, uncompressed: 5 }], { zip64: true }),
];

/** Random buffers, some starting with a format's signature so parsing gets past the first check. */
function* cases(seed: number, count: number): Generator<Uint8Array> {
  const rand = prng(seed);
  const prefixes = ['', 'SIMPLE  =                    T', 'XISF0100', 'LUCAM-RECORDER', 'FSTF\u0002', 'PK\u0005\u0006', 'RIFF', 'II*\u0000'];
  for (let i = 0; i < count; i++) {
    const kind = i % 3;
    if (kind === 0) {
      const prefix = enc.encode(prefixes[Math.floor(rand() * prefixes.length)]!);
      yield concat(prefix, randomBytes(rand, Math.floor(rand() * 7000)));
    } else {
      // Mutate a valid file: flip bytes, then maybe truncate or append.
      const base = VALID[Math.floor(rand() * VALID.length)]!.slice();
      const flips = 1 + Math.floor(rand() * 20);
      for (let f = 0; f < flips; f++) base[Math.floor(rand() * base.length)] = Math.floor(rand() * 256);
      const cut = kind === 1 ? Math.floor(rand() * base.length) : base.length;
      yield concat(base.subarray(rand() < 0.5 ? 0 : Math.floor(rand() * 40), cut), rand() < 0.3 ? randomBytes(rand, 30) : new Uint8Array(0));
    }
  }
}

const isResult = (r: { ok: boolean } & ({ code?: string } | object)) =>
  r.ok === true || (r.ok === false && 'code' in r && typeof r.code === 'string');

test('parsers never throw on random or mutated bytes', async () => {
  let n = 0;
  for (const bytes of cases(20261209, 1500)) {
    n++;
    const ctx = `case ${n}, ${bytes.length} bytes`;
    const read = bytesReader(bytes);
    try {
      for (const r of [
        parseFitsHdu(bytes, true), parseFitsHdu(bytes, false), parseXisf(bytes), parseSer(bytes, bytes.length), parseSer(bytes),
        parseAdv(bytes), checkMagic('.cr2', bytes), checkMagic('.avi', bytes), listZip(bytes, bytes.length),
        listZip(bytes, bytes.length + 1000), await inspectFits(read, bytes.length), await inspectXisf(read, bytes.length),
        await inspectZip(read, bytes.length),
      ]) assert.ok(isResult(r), `${ctx}: ${JSON.stringify(r).slice(0, 200)}`);
      for (const ext of FILE_EXTENSIONS) {
        const ins = await inspectFile(read, bytes.length, ext);
        assert.ok(ins.status === 'ok' || ins.status === 'error', ctx);
        for (const category of ['science', 'dark', 'other', 'archive'] as const) checkFile({ category, inspection: ins }, CTX);
      }
    } catch (e) {
      assert.fail(`${ctx} threw: ${(e as Error).stack}`);
    }
  }
});

test('a lying file size or a short reader does not make readers throw', async () => {
  for (const bytes of VALID) {
    for (const size of [0, 1, bytes.length - 1, bytes.length * 3, 2 ** 53 - 1, -1, 1.5, NaN]) {
      for (const ext of ['.fits', '.xisf', '.ser', '.adv', '.zip', '.nef'] as const) {
        const ins = await inspectFile(bytesReader(bytes), size, ext);
        assert.ok(ins.status === 'ok' || ins.status === 'error', `${ext} size ${size}`);
      }
    }
  }
});
