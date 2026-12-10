// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from 'vitest';
import { MAX_URL_LENGTH, findEmails, issueDraft, issueLink, mentions, parseLabels } from './inbox';

const REPO = 'example/repo';
const msg = (o: object = {}) => ({ id: 'C-7K2QX', topic: 'bug' as const, subject: 'Maps fail', message: 'The map is blank.', ...o });

describe('issue draft', () => {
  test('never carries the sender: only subject, topic, ref and message', () => {
    const d = issueDraft({ ...msg(), email: 'sender@example.test', name: 'Sam Sender', sender: { sub: 'sub-1' } } as never);
    const link = issueLink(REPO, d);
    for (const secret of ['sender@example.test', 'Sam', 'sub-1', encodeURIComponent('sender@example.test')]) {
      expect(link.url).not.toContain(secret);
    }
    expect(d.body).toContain('C-7K2QX');
    expect(d.body).toContain('The map is blank.');
  });

  test('an email written in the message is left for the admin, and found for the warning', () => {
    const d = issueDraft(msg({ message: 'Write to me at sam@example.test please' }));
    expect(d.body).toContain('sam@example.test');
    expect(findEmails(`${d.title}\n${d.body}`)).toEqual(['sam@example.test']);
    expect(findEmails('no addresses here, just @handle')).toEqual([]);
  });

  test('labels follow the topic', () => {
    expect(issueDraft(msg({ topic: 'bug' })).labels).toBe('bug');
    expect(issueDraft(msg({ topic: 'feedback' })).labels).toBe('enhancement');
    expect(issueDraft(msg({ topic: 'help' })).labels).toBe('question');
    expect(parseLabels(' bug, ,bug,question ')).toEqual(['bug', 'question']);
  });

  test('mentions ignores case and empty needles', () => {
    expect(mentions('Hello SAM@Example.test', 'sam@example.test')).toBe(true);
    expect(mentions('anything', '')).toBe(false);
    expect(mentions('anything', null)).toBe(false);
  });
});

describe('issue link', () => {
  test('encodes title, body and labels for the repository', () => {
    const l = issueLink(REPO, { title: 'A & B?', body: 'line1\nline2 #3 é', labels: 'bug, help wanted' });
    const u = new URL(l.url);
    expect(u.origin + u.pathname).toBe('https://github.com/example/repo/issues/new');
    expect(u.searchParams.get('title')).toBe('A & B?');
    expect(u.searchParams.get('body')).toBe('line1\nline2 #3 é');
    expect(u.searchParams.get('labels')).toBe('bug,help wanted');
    expect(l.truncated).toBe(false);
    expect(l.length).toBe(l.url.length);
  });

  test('omits labels when there are none', () => {
    expect(new URL(issueLink(REPO, { title: 't', body: 'b', labels: ' ' }).url).searchParams.has('labels')).toBe(false);
  });

  test('a long body is cut to fit, with a note, at the longest length that fits', () => {
    const l = issueLink(REPO, { title: 't', body: '😀 long text %&\n'.repeat(2000), labels: 'bug' });
    expect(l.truncated).toBe(true);
    expect(l.url.length).toBeLessThanOrEqual(MAX_URL_LENGTH);
    expect(l.length).toBe(l.url.length);
    expect(l.body).toContain('cut to fit the link');
    // Round-trips as valid text (no split surrogate pair).
    expect(new URL(l.url).searchParams.get('body')).toBe(l.body);
    expect(() => decodeURIComponent(l.url.split('body=')[1].split('&')[0])).not.toThrow();
  });
});
