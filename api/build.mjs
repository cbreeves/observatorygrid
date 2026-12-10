// Bundles each Lambda handler into dist/<name>/index.mjs for `aws cloudformation package`.
import { build, context } from 'esbuild';
import { rmSync } from 'node:fs';

const handlers = ['admin', 'analysis-ready', 'auth', 'authorizer', 'costs', 'costs-fetch', 'equipment', 'inbox', 'observation-inspect', 'profile', 'requests', 'researcher', 'responses', 'responses-sweep', 'usage-collect', 'usage-read'];
// --watch: rebuild on every change (local-infra/up.sh); stays running until interrupted.
const watch = process.argv.includes('--watch');
rmSync('dist', { recursive: true, force: true });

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
      legalComments: 'none',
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
