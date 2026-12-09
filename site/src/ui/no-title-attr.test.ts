// SPDX-License-Identifier: Apache-2.0
// `title=` attributes aren't used for information: keyboard and touch users never see them
// (docs/design/help.md §3). Use a Tip or visible text. The allow-list holds what predates the rule.
import { expect, test } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..');

/** `file:tag` -> why a title attribute is acceptable there (or a known leftover to remove). */
const ALLOWED: Record<string, string> = {
  'admin/UsageTab.tsx:option': 'predates the rule: explains why a period is disabled; to move to visible text',
  'components/Header.tsx:Link': 'predates the rule: the avatar link also has a visually-hidden name',
  'researcher/ApplicationForm.tsx:span': 'predates the rule: the 👁 marker also has screen-reader text',
  'dev/UiGallery.tsx:span': 'predates the rule: the 👁 marker also has screen-reader text',
};

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) yield p;
  }
}

/** Opening tags of host (lower-case) elements and of Link, with their attribute text. */
export function tagsWithTitle(text: string): string[] {
  const found: string[] = [];
  const open = /<([a-z][a-z0-9]*|Link|NavLink)\b/g;
  let m: RegExpExecArray | null;
  while ((m = open.exec(text))) {
    let depth = 0;
    let i = open.lastIndex;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0 && text[i - 1] !== '=') break;
    }
    // Only top-level attributes: drop what is inside braces.
    let top = '';
    depth = 0;
    for (const c of text.slice(open.lastIndex, i)) {
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (depth === 0) top += c;
    }
    if (/\stitle=/.test(top)) found.push(m[1]);
  }
  return found;
}

test('the detector finds title attributes on host elements, not on components', () => {
  expect(tagsWithTitle('<span title="x">a</span>')).toEqual(['span']);
  expect(tagsWithTitle('<option\n value={a}\n title={t ?? undefined}>')).toEqual(['option']);
  expect(tagsWithTitle('<Group title="x"><p>y</p></Group>')).toEqual([]);
  expect(tagsWithTitle('<span className="a">{`title=${x}`}</span>')).toEqual([]);
});

test('no new informational title= attributes in site/src', () => {
  const bad: string[] = [];
  const used = new Set<string>();
  for (const file of sources(SRC)) {
    const rel = relative(SRC, file).replaceAll('\\', '/');
    for (const tag of new Set(tagsWithTitle(readFileSync(file, 'utf8')))) {
      const key = `${rel}:${tag}`;
      if (key in ALLOWED) used.add(key);
      else bad.push(key);
    }
  }
  expect(bad).toEqual([]);
  // Keep the allow-list honest: remove entries that are no longer needed.
  expect([...used].sort()).toEqual(Object.keys(ALLOWED).sort());
});
