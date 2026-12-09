// SPDX-License-Identifier: Apache-2.0
// Prints the spike results (JSON lines from the service scripts) as a Markdown
// matrix: one table per service, one row per check, one column per candidate.
import { readFileSync } from 'node:fs';

const [resultsFile, versionsFile] = process.argv.slice(2);
const rows = readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const versions = versionsFile ? JSON.parse(readFileSync(versionsFile, 'utf8')) : {};

const cell = (r) => {
  if (!r) return '—';
  const mark = { works: 'works', partly: '**partly**', fails: '**fails**' }[r.status];
  return r.note ? `${mark}: ${r.note.replaceAll('|', '\\|')}` : mark;
};

const lines = [];
if (Object.keys(versions).length) {
  lines.push(`Tested: ${Object.entries(versions).map(([k, v]) => `${k} \`${v}\``).join(', ')}`, '');
}
for (const service of [...new Set(rows.map((r) => r.service))]) {
  const mine = rows.filter((r) => r.service === service);
  const candidates = [...new Set(mine.map((r) => r.candidate))];
  const keys = [...new Set(mine.map((r) => `${r.command}\u0000${r.detail}`))];
  lines.push(`### ${service}`, '', `| Command | Case | ${candidates.join(' | ')} |`, `| --- | --- | ${candidates.map(() => '---').join(' | ')} |`);
  for (const key of keys) {
    const [command, detail] = key.split('\u0000');
    const cells = candidates.map((c) => cell(mine.find((r) => r.candidate === c && r.command === command && r.detail === detail)));
    lines.push(`| ${command} | ${detail} | ${cells.join(' | ')} |`);
  }
  const totals = candidates.map((c) => {
    const n = (s) => mine.filter((r) => r.candidate === c && r.status === s).length;
    return `${c}: ${n('works')} works, ${n('partly')} partly, ${n('fails')} fails`;
  });
  lines.push('', totals.join('; '), '');
}
process.stdout.write(lines.join('\n') + '\n');
