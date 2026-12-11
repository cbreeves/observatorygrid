import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { searchForWorkspaceRoot } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
// The licence notices of the packages bundled into the site, served at /third-party-notices.txt (T-123).
import { viteNotices } from '../tools/third-party-notices.mjs';

// ../shared: plain TypeScript shared with the API (imported by relative path, bundled like src/).
const shared = fileURLToPath(new URL('../shared', import.meta.url));

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  // The app version the contact form can include as a technical detail.
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react(), viteNotices({ id: 'site', title: 'ObservatoryGrid website (observatorygrid.space)' })],
  // The dev server serves files outside the site only from the folders allowed here.
  server: { fs: { allow: [searchForWorkspaceRoot(process.cwd()), shared] } },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
