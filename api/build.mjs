// Bundles each Lambda handler into dist/<name>/index.mjs for `aws cloudformation package`, with the
// licence notices of the packages bundled into it in dist/<name>/THIRD-PARTY-NOTICES.txt (T-123).
import { build, context } from 'esbuild';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { esbuildNotices } from '../tools/third-party-notices.mjs';

const handlers = ['admin', 'analysis-ready', 'auth', 'authorizer', 'costs', 'costs-fetch', 'equipment', 'inbox', 'observation-inspect', 'profile', 'requests', 'researcher', 'responses', 'responses-sweep', 'usage-collect', 'usage-read'];
// --watch: rebuild on every change (local-infra/up.sh); stays running until interrupted.
const watch = process.argv.includes('--watch');
rmSync('dist', { recursive: true, force: true });
// The CI check (tools/check_notices.py) reads build/notices/api-<name>.json; drop those of removed handlers.
const lists = new URL('../build/notices/', import.meta.url);
for (const f of existsSync(lists) ? readdirSync(lists) : []) if (f.startsWith('api-')) rmSync(new URL(f, lists));

await Promise.all(
  handlers.map(async (name) => {
    const options = {
      entryPoints: [`src/handlers/${name}.ts`],
      outfile: `dist/${name}/index.mjs`,
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      minify: true,
      sourcemap: false,
      // License comments go into THIRD-PARTY-NOTICES.txt (with each package's full licence text) instead.
      legalComments: 'none',
      metafile: true,
      plugins: [esbuildNotices({ id: `api-${name}`, title: `ObservatoryGrid API, ${name} function` })],
      // Some bundled CommonJS dependencies call require(); give ESM output one.
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    };
    if (watch) {
      const ctx = await context(options);
      await ctx.rebuild();
      await ctx.watch();
    } else {
      await build(options);
    }
  }),
);
console.log(`Built ${handlers.join(', ')} into dist/${watch ? ' (watching for changes)' : ''}`);
