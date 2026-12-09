// Bundles each Lambda handler into dist/<name>/index.mjs for `aws cloudformation package`.
import { build } from 'esbuild';
import { rmSync } from 'node:fs';

const handlers = ['admin', 'auth', 'authorizer', 'profile', 'researcher', 'usage-collect', 'usage-read'];
rmSync('dist', { recursive: true, force: true });

await Promise.all(
  handlers.map((name) =>
    build({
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
    }),
  ),
);
console.log(`Built ${handlers.join(', ')} into dist/`);
