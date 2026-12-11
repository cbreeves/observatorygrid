// SPDX-License-Identifier: Apache-2.0
// Third-party notices for a bundle (T-123, LICENSING.md "Third-party notices in the bundles").
//
// From the list of modules a bundler actually put into a bundle (esbuild's metafile inputs for the API,
// Rollup's module ids for the site), it finds each npm package (the directory after the last
// `node_modules/`), and writes one notices file with every package's name, version, declared license,
// source URL, copyright lines and full license text (its LICENSE/LICENCE/COPYING file, else the license
// comment in the bundled files; plus an Apache NOTICE file when present). Packages with the same text
// share one copy. A package whose text can't be found fails the build: after reading its license, give it
// one in tools/third-party-notices/overrides.json (a text file in that directory and the reason).
//
// It also writes build/notices/<id>.json (the bundle's raw module list and its notices file) for the
// independent CI check, tools/check_notices.py.
//
// Used by api/build.mjs (esbuild plugin) and site/vite.config.ts (Vite plugin); also a CLI, for tests:
//   node tools/third-party-notices.mjs --id ID --title TITLE --out FILE [--base DIR] MODULE...
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OVERRIDES = join(ROOT, 'tools', 'third-party-notices');
// OG_NOTICES_LIST_DIR: another place for the module lists (the tests use a temporary directory).
const LIST_DIR = process.env.OG_NOTICES_LIST_DIR ?? join(ROOT, 'build', 'notices');
const LICENSE_FILE = /^(licen[cs]e|copying)(-[a-z0-9]+)?(\.(md|txt|markdown))?$/i;
const NOTICE_FILE = /^notice(\.(md|txt))?$/i;

/** A module id from a bundler -> absolute file path, or null for virtual modules. */
function modulePath(id, base) {
  let p = id.replace(/^\0+/, '').replace(/[?#].*$/, '');
  if (p.startsWith('file://')) p = fileURLToPath(p);
  if (!p || p.startsWith('virtual:') || p.startsWith('node:')) return null;
  return isAbsolute(p) ? p : resolve(base, p);
}

/** Absolute file path -> its package's root directory, or null when it isn't inside node_modules. */
export function packageDir(file) {
  const parts = file.split(/[\\/]/);
  const i = parts.lastIndexOf('node_modules');
  if (i < 0 || i + 1 >= parts.length) return null;
  const n = parts[i + 1].startsWith('@') ? 2 : 1;
  if (i + n >= parts.length) return null;
  return parts.slice(0, i + 1 + n).join('/');
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function repoUrl(pkg) {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!r) return pkg.homepage ?? null;
  if (/^[\w.-]+\/[\w.-]+$/.test(r)) return `https://github.com/${r}`;
  if (r.startsWith('github:')) return `https://github.com/${r.slice(7)}`;
  return r.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '');
}

function declaredLicense(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(' OR ');
  return 'UNKNOWN';
}

/** The first license comment (/*! … *\/, @license or @preserve) in the given files, without comment markers. */
function licenseComment(files) {
  for (const f of files) {
    let src;
    try {
      src = readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    for (const m of src.matchAll(/\/\*([\s\S]*?)\*\//g)) {
      const body = m[1];
      if (!(body.startsWith('!') || /@license|@preserve/.test(body))) continue;
      if (!/copyright|licen[cs]e|permission/i.test(body)) continue;
      const lines = body
        .replace(/^!/, '')
        .split('\n')
        .map((l) => l.replace(/^\s*\*? ?/, '').trimEnd())
        .filter((l) => !/^@(preserve|license)\s*$/.test(l.trim()));
      const min = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
      return lines.map((l) => l.slice(min)).join('\n').trim();
    }
  }
  return null;
}

/** tools/third-party-notices/overrides.json: package name -> license text, for packages that ship none. */
function overrideText(name) {
  const file = join(OVERRIDES, 'overrides.json');
  const entry = existsSync(file) ? readJson(file)[name] : undefined;
  return entry?.file ? readFileSync(join(OVERRIDES, entry.file), 'utf8').trim() : null;
}

/**
 * Packages in a list of module ids: Map "name@version" -> {name, version, license, source, text, notice}.
 * Throws when a package's license text can't be found.
 */
export function collectPackages(ids, base = process.cwd()) {
  const byDir = new Map();
  for (const id of ids) {
    const file = modulePath(id, base);
    const dir = file && packageDir(file);
    if (!dir) continue;
    if (!byDir.has(dir)) byDir.set(dir, new Set());
    byDir.get(dir).add(file);
  }
  const packages = new Map();
  const missing = [];
  for (const [dir, files] of byDir) {
    const pkg = readJson(join(dir, 'package.json'));
    const key = `${pkg.name}@${pkg.version}`;
    if (packages.has(key)) continue;
    const entries = readdirSync(dir);
    const licenseFiles = entries.filter((e) => LICENSE_FILE.test(e)).sort();
    const noticeFile = entries.find((e) => NOTICE_FILE.test(e));
    let text = licenseFiles.map((e) => readFileSync(join(dir, e), 'utf8').trim()).join('\n\n') || null;
    if (!text) text = overrideText(pkg.name);
    if (!text) text = licenseComment([...files].sort());
    if (!text) {
      missing.push(`${key} (${relative(ROOT, dir)}): no license file or license comment; add it to tools/third-party-notices/overrides.json`);
      continue;
    }
    packages.set(key, {
      name: pkg.name,
      version: pkg.version,
      license: declaredLicense(pkg),
      source: repoUrl(pkg),
      text: text.replace(/\r\n/g, '\n'),
      notice: noticeFile ? readFileSync(join(dir, noticeFile), 'utf8').trim().replace(/\r\n/g, '\n') : null,
    });
  }
  if (missing.length) throw new Error(`third-party notices: license text not found for\n  ${missing.join('\n  ')}`);
  return packages;
}

/** The copyright lines of a license or notice text. */
function copyrights(text) {
  // "Copyright 2019 Amazon…", "Copyright (c) Don Cross", "© 2020 …"; not license prose ("copyright notice that…",
  // "(c) You must retain…") or the Apache appendix's "Copyright [yyyy] [name of copyright owner]".
  const line = /^(copyright\s+(\(c\)|©|\d|[A-Z])|©\s*\S|\(c\)\s*\d)/i;
  return [...new Set(text.split('\n').map((l) => l.trim()).filter((l) => line.test(l) && !/^copyright\s+(notice|license|owner)/i.test(l) && !l.includes('[yyyy]')))];
}

/** The notices file's text. Packages with the same license and notice text share one copy of it. */
export function renderNotices(title, packages) {
  const groups = new Map();
  for (const p of [...packages.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
    const k = `${p.text}\0${p.notice ?? ''}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const rule = '='.repeat(78);
  const out = [
    `Third-party software notices: ${title}`,
    '',
    'This file is distributed with the bundle. It lists every third-party package bundled into it, with',
    'its license, copyright lines and full license text, as those licenses require. ObservatoryGrid\'s own',
    'code is licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0).',
    '',
    `Packages (${packages.size}):`,
    ...[...packages.values()].map((p) => `  ${p.name}@${p.version} (${p.license})`).sort(),
  ];
  for (const ps of groups.values()) {
    out.push('', rule);
    for (const p of ps) {
      out.push(`${p.name}@${p.version}`);
      out.push(`  License: ${p.license}`);
      if (p.source) out.push(`  Source: ${p.source}`);
      if (/MPL/i.test(p.license)) {
        out.push(`  Source code form: unmodified; available from ${p.source ?? 'the npm registry'} and as the npm package ${p.name}@${p.version}`);
      }
      for (const c of copyrights(`${p.text}\n${p.notice ?? ''}`)) out.push(`  ${c}`);
    }
    out.push('', '-'.repeat(78), ps[0].text);
    if (ps[0].notice) out.push('', '-- NOTICE --', ps[0].notice);
  }
  return `${out.join('\n')}\n`;
}

/**
 * Write a bundle's notices file and its module list (build/notices/<id>.json) for the CI check.
 * Returns the packages.
 */
export function writeNotices({ id, title, ids, out, base = process.cwd() }) {
  const packages = collectPackages(ids, base);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, renderNotices(title, packages));
  mkdirSync(LIST_DIR, { recursive: true });
  const modules = ids.map((m) => modulePath(m, base)).filter(Boolean).sort();
  writeFileSync(join(LIST_DIR, `${id}.json`), `${JSON.stringify({ notices: resolve(out), modules }, null, 1)}\n`);
  return packages;
}

/** esbuild plugin: writes the notices next to the outfile after every (re)build. Needs `metafile: true`. */
export function esbuildNotices({ id, title, file = 'THIRD-PARTY-NOTICES.txt' }) {
  return {
    name: 'third-party-notices',
    setup(build) {
      const base = build.initialOptions.absWorkingDir ?? process.cwd();
      build.onEnd((result) => {
        if (!result.metafile) return;
        try {
          writeNotices({ id, title, ids: Object.keys(result.metafile.inputs), out: resolve(base, dirname(build.initialOptions.outfile), file), base });
        } catch (e) {
          return { errors: [{ text: e.message }] };
        }
      });
    },
  };
}

/** Vite/Rollup plugin: emits `file` into the build output from the modules in the bundle's chunks. */
export function viteNotices({ id, title, file = 'third-party-notices.txt' }) {
  let modules = [];
  return {
    name: 'third-party-notices',
    apply: 'build',
    generateBundle(_options, bundle) {
      const ids = new Set();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk') for (const m of Object.keys(chunk.modules)) ids.add(m);
      }
      const packages = collectPackages([...ids]);
      this.emitFile({ type: 'asset', fileName: file, source: renderNotices(title, packages) });
      modules = [...ids].map((m) => modulePath(m, process.cwd())).filter(Boolean).sort();
    },
    writeBundle(options) {
      const out = resolve(options.dir ?? dirname(options.file), file);
      mkdirSync(LIST_DIR, { recursive: true });
      writeFileSync(join(LIST_DIR, `${id}.json`), `${JSON.stringify({ notices: out, modules }, null, 1)}\n`);
    },
  };
}

// CLI (tests): node tools/third-party-notices.mjs --id ID --title TITLE --out FILE [--base DIR] MODULE...
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = {};
  const ids = [];
  for (let i = 0; i < args.length; i++) {
    if (['--id', '--title', '--out', '--base'].includes(args[i])) opt[args[i].slice(2)] = args[++i];
    else ids.push(args[i]);
  }
  try {
    const packages = writeNotices({ id: opt.id, title: opt.title, ids, out: opt.out, base: opt.base ?? process.cwd() });
    console.log(`${packages.size} packages -> ${opt.out}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
