import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { auditOrUndo, retried, RETRY_DELAYS_MS, undoAll, UndoFailed } from '../src/lib/audit-guard.ts';
import { HttpError } from '../src/lib/http.ts';

let waits: number[];
let errors: unknown[][];
const wait = async (ms: number) => void waits.push(ms);
const realError = console.error;

beforeEach(() => {
  waits = [];
  errors = [];
  console.error = (...args: unknown[]) => void errors.push(args);
});

afterEach(() => {
  console.error = realError;
});

const failing = (times: number, name = 'ProvisionedThroughputExceededException') => {
  let calls = 0;
  const fn = async () => {
    calls++;
    if (calls <= times) {
      const err = new Error('boom');
      err.name = name;
      throw err;
    }
    return 'ok';
  };
  return { fn, calls: () => calls };
};

test('retried: three attempts over about two seconds, then the last error', async () => {
  assert.equal(RETRY_DELAYS_MS.reduce((a, b) => a + b, 0), 2000);
  const once = failing(1);
  assert.equal(await retried(once.fn, wait), 'ok');
  assert.deepEqual(waits, [500]);
  waits = [];
  const always = failing(9);
  await assert.rejects(retried(always.fn, wait), /boom/);
  assert.equal(always.calls(), 3);
  assert.deepEqual(waits, [500, 1500]);
});

test('retried: an error that is not retryable is thrown at once', async () => {
  const f = failing(9, 'ValidationException');
  await assert.rejects(retried(f.fn, wait, (e) => (e as Error).name !== 'ValidationException'));
  assert.equal(f.calls(), 1);
  assert.deepEqual(waits, []);
});

test('auditOrUndo: a write that succeeds after a retry is not undone', async () => {
  let undone = false;
  const f = failing(1);
  await auditOrUndo({ write: f.fn, undo: async () => void (undone = true), wait, context: { action: 'x' }, manualFix: 'fix' });
  assert.equal(undone, false);
  assert.equal(f.calls(), 2);
});

test('auditOrUndo: a write that keeps failing is undone: 500 not_applied', async () => {
  let undone = false;
  const err = await auditOrUndo({ write: failing(9).fn, undo: async () => void (undone = true), wait, context: { action: 'x', sub: 's1' }, manualFix: 'fix' }).catch((e) => e);
  assert.ok(err instanceof HttpError);
  assert.equal(err.status, 500);
  assert.equal(err.code, 'not_applied');
  assert.equal(undone, true);
  assert.match(JSON.stringify(errors), /undone.*s1/);
});

test('auditOrUndo: a failed undo is logged with what is left: 500 partially_applied naming the fix', async () => {
  const err = await auditOrUndo({
    write: failing(9).fn,
    undo: () => undoAll([{ label: 'step one', run: async () => { throw new Error('nope'); } }, { label: 'step two', run: async () => {} }]),
    wait,
    context: { action: 'x', sub: 's1' },
    manualFix: 'Do the thing for s1.',
  }).catch((e) => e);
  assert.ok(err instanceof HttpError);
  assert.equal(err.code, 'partially_applied');
  assert.match(err.message, /Do the thing for s1\./);
  const logged = JSON.stringify(errors);
  assert.match(logged, /step one \(Error\)/);
  assert.ok(!logged.includes('step two'));
  assert.match(logged, /Do the thing for s1/);
});

test('auditOrUndo: passThrough errors are thrown as they are, without retry or undo', async () => {
  let undone = false;
  const f = failing(9, 'TransactionCanceledException');
  const err = await auditOrUndo({
    write: f.fn,
    undo: async () => void (undone = true),
    wait,
    context: {},
    manualFix: '',
    passThrough: (e) => (e as Error).name === 'TransactionCanceledException',
  }).catch((e) => e);
  assert.equal(err.name, 'TransactionCanceledException');
  assert.equal(f.calls(), 1);
  assert.equal(undone, false);
});

test('undoAll: tries every step and names the failed ones', async () => {
  const ran: string[] = [];
  const err = await undoAll([
    { label: 'a', run: async () => { ran.push('a'); throw new Error('x'); } },
    { label: 'b', run: async () => void ran.push('b') },
  ]).catch((e) => e);
  assert.deepEqual(ran, ['a', 'b']);
  assert.ok(err instanceof UndoFailed);
  assert.deepEqual(err.steps, ['a (Error)']);
});
