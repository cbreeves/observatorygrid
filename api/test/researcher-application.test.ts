// The lifecycle rules (api/src/lib/researcher-application.ts). The form's rules are tested in
// shared/test/researcher-application.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  type ApplicationState,
  canEdit,
  canSubmitAfter,
  canSubmitNew,
  isBanned,
  nextSteps,
} from '../src/lib/researcher-application.ts';

// ------------------------------------------------------------ lifecycle

const NOW = new Date('2026-12-09T12:00:00Z');

function app(createdAt: string, status: ApplicationState['status'], resubmission?: ApplicationState['resubmission']): ApplicationState {
  return { id: createdAt, status, createdAt, resubmission };
}

test('with no application, a user may submit', () => {
  assert.deepEqual(nextSteps([], false, NOW), {
    canSubmitNew: true, canEdit: false, canWithdraw: false, canSubmitAfter: null, banned: false, isResearcher: false,
  });
});

test('one pending application at most', () => {
  const apps = [app('2026-12-01T00:00:00Z', 'pending')];
  assert.equal(canSubmitNew(apps, false, NOW), false);
  assert.equal(nextSteps(apps, false, NOW).canWithdraw, true);
});

test('after a withdrawal or an approval-then-removal, a user may submit again', () => {
  assert.equal(canSubmitNew([app('2026-12-01T00:00:00Z', 'withdrawn')], false, NOW), true);
  assert.equal(canSubmitNew([app('2026-12-01T00:00:00Z', 'approved')], false, NOW), true);
});

test('already a researcher: no new application and no edit', () => {
  assert.equal(canSubmitNew([], true, NOW), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'edit' })], true), false);
});

test('a ban is taken from the latest rejection, so a later withdrawal does not lift it', () => {
  const apps = [
    app('2026-10-01T00:00:00Z', 'rejected', { option: 'banned' }),
    app('2026-11-01T00:00:00Z', 'withdrawn'),
  ];
  assert.equal(isBanned(apps), true);
  assert.equal(canSubmitNew(apps, false, NOW), false);
  assert.equal(canSubmitAfter(apps, false, NOW), null);
  // A lifted ban (terms changed later) no longer applies.
  apps[0].resubmission = { option: 'after', after: '2026-11-01T00:00:00Z' };
  assert.equal(canSubmitNew(apps, false, NOW), true);
});

test('a waiting period blocks new applications until its date, and withdrawing does not skip it', () => {
  const rejected = app('2026-11-01T00:00:00Z', 'rejected', { option: 'after', after: '2026-12-31T00:00:00Z' });
  assert.equal(canSubmitNew([rejected], false, NOW), false);
  assert.equal(canSubmitAfter([rejected], false, NOW), '2026-12-31T00:00:00Z');
  assert.equal(canSubmitNew([rejected, app('2026-11-15T00:00:00Z', 'withdrawn')], false, NOW), false);
  assert.equal(canSubmitNew([rejected], false, new Date('2026-12-31T00:00:00Z')), true);
  assert.equal(canSubmitAfter([rejected], false, new Date('2026-12-31T00:00:01Z')), null);
});

test('editing is allowed only when the current application\'s rejection allows it', () => {
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'edit' })], false), true);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'after', after: '2026-12-02T00:00:00Z' })], false), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'banned' })], false), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'pending')], false), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'withdrawn')], false), false);
  assert.equal(canEdit([], false), false);
  // An older editable rejection does not make a newer application editable.
  assert.equal(canEdit([app('2026-10-01T00:00:00Z', 'rejected', { option: 'edit' }), app('2026-11-01T00:00:00Z', 'withdrawn')], false), false);
  // While editing is the way forward, a new application is not.
  assert.equal(canSubmitNew([app('2026-12-01T00:00:00Z', 'rejected', { option: 'edit' })], false, NOW), false);
});
