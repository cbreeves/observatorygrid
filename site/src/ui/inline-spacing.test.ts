// SPDX-License-Identifier: Apache-2.0
// docs/design/ui.md §6: spacing and type sizes come from classes and tokens, never from style={{…}}.
import { expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..');
const BANNED = /\b(margin\w*|padding\w*|gap|rowGap|columnGap|fontSize)\s*:/;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

/** The object literal of every style={{ … }} in the source (balanced braces). */
function inlineStyles(source: string): string[] {
  const found: string[] = [];
  const re = /style=\{\{/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let depth = 2;
    let i = m.index + m[0].length;
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      i++;
    }
    found.push(source.slice(m.index + m[0].length, i - 2));
  }
  return found;
}

test('the detector finds spacing in style={{…}} and ignores other properties', () => {
  const bad = inlineStyles(`<div style={{ marginTop: 4 }} /><p style={{ color: 'red', fontSize: '2rem' }} />`);
  expect(bad.filter((s) => BANNED.test(s))).toHaveLength(2);
  expect(inlineStyles(`<span style={{ whiteSpace: 'pre-wrap' }} />`).filter((s) => BANNED.test(s))).toHaveLength(0);
  expect(BANNED.test(' paddingInline: 3 ')).toBe(true);
  expect(BANNED.test(' gap: 3 ')).toBe(true);
});

test('no .tsx under site/src passes margin, padding, gap or fontSize through style={{…}}', () => {
  const offenders = tsxFiles(SRC).flatMap((f) =>
    inlineStyles(readFileSync(f, 'utf8'))
      .filter((s) => BANNED.test(s))
      .map((s) => `${relative(SRC, f)}: style={{${s}}}`),
  );
  expect(offenders).toEqual([]);
});
