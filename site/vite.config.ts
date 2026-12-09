import { fileURLToPath } from 'node:url';
import { searchForWorkspaceRoot } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// ../shared: plain TypeScript shared with the API (imported by relative path, bundled like src/).
const shared = fileURLToPath(new URL('../shared', import.meta.url));

export default defineConfig({
  plugins: [react()],
  // The dev server serves files outside the site only from the folders allowed here.
  server: { fs: { allow: [searchForWorkspaceRoot(process.cwd()), shared] } },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
