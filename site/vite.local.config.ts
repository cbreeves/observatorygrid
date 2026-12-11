// SPDX-License-Identifier: Apache-2.0
// Vite config for local runs only (local-infra/up.sh; docs/design/local-infra.md §2, §6).
// The site is built (watching) and served by `vite preview`, not the dev server, because the production
// Content-Security-Policy (script-src 'self', connect-src 'self') would block the dev server's inline
// refresh preamble and its websocket. So CSP violations that happen in production show up here too.
//   - `/api` is proxied to SAM local on 127.0.0.1:3000, adding the origin header CloudFront adds in AWS
//     (local-infra/.generated/proxy.json; docs/design/authorization.md §13);
//   - every response carries the headers in local-infra/.generated/csp.json (from hosting.yaml);
//   - unknown paths fall back to index.html (single-page app).
// HTTPS (up.sh --https): OG_LOCAL_HTTPS_CERT and OG_LOCAL_HTTPS_KEY name the mkcert files.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import { viteNotices } from '../tools/third-party-notices.mjs';

const { version } = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
const csp = resolve(__dirname, '../local-infra/.generated/csp.json');
if (!existsSync(csp)) throw new Error('local-infra/.generated/csp.json is missing: run local-infra/generate.py (up.sh does).');
const headers: Record<string, string> = JSON.parse(readFileSync(csp, 'utf8')).headers;
const proxyFile = resolve(__dirname, '../local-infra/.generated/proxy.json');
if (!existsSync(proxyFile)) throw new Error('local-infra/.generated/proxy.json is missing: run local-infra/generate.py (up.sh does).');
const originHeaders: Record<string, string> = JSON.parse(readFileSync(proxyFile, 'utf8')).headers;

const cert = process.env.OG_LOCAL_HTTPS_CERT;
const key = process.env.OG_LOCAL_HTTPS_KEY;
const https = cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined;

const serve = {
  host: 'localhost',
  port: 5173,
  strictPort: true,
  https,
  headers,
  proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false, headers: originHeaders } },
  // ../shared: plain TypeScript shared with the API (imported by relative path).
  fs: { allow: [searchForWorkspaceRoot(process.cwd()), resolve(__dirname, '../shared')] },
};

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react(), viteNotices({ id: 'local-site', title: 'ObservatoryGrid website (local run)' })],
  build: { outDir: resolve(__dirname, '../build/local-site'), emptyOutDir: true },
  server: serve,
  preview: serve,
});
