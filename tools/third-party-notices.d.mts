// SPDX-License-Identifier: Apache-2.0
// Types for tools/third-party-notices.mjs, imported by site/vite.config.ts and site/vite.local.config.ts.
import type { Plugin } from 'vite';

export interface BundledPackage {
  name: string;
  version: string;
  license: string;
  source: string | null;
  text: string;
  notice: string | null;
}

export function packageDir(file: string): string | null;
export function collectPackages(ids: string[], base?: string): Map<string, BundledPackage>;
export function renderNotices(title: string, packages: Map<string, BundledPackage>): string;
export function writeNotices(options: { id: string; title: string; ids: string[]; out: string; base?: string }): Map<string, BundledPackage>;
export function viteNotices(options: { id: string; title: string; file?: string }): Plugin;
