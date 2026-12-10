// SPDX-License-Identifier: Apache-2.0
// Group names suggested from the first header block of a file, read in the browser with the shared readers
// (shared/responses, T-070). Nothing is uploaded or stored: only the suggested text is used. Never throws.
import { extensionOf, frameTypeOf, inspectFile, sanitizeSegment, type Category } from '../../../shared/responses';

export interface Suggestion {
  /** The category the header's frame type names, if it names one. */
  category?: Category;
  /** A group for `category` (or for the section the file is dropped in). */
  group?: string;
  /** Whether the header holds the exact site location or the observer's name (the license step warns about them). */
  hasLocation: boolean;
  hasObserver: boolean;
}

const fileReader = (file: File) => async (offset: number, length: number) =>
  new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());

const num = (n: number) => String(Math.round(n * 10) / 10);

export function groupFor(category: Category, p: { object?: string; filter?: string; exposureS?: number; ccdTempC?: number }): string | undefined {
  switch (category) {
    case 'science': {
      const target = p.object ? sanitizeSegment(p.object) : '';
      const filter = p.filter ? sanitizeSegment(p.filter) : '';
      return target ? (filter ? `${target}/${filter}` : target) : undefined;
    }
    case 'dark': {
      if (p.exposureS === undefined) return undefined;
      return p.ccdTempC === undefined ? `${num(p.exposureS)}s` : `${num(p.exposureS)}s ${num(p.ccdTempC)}C`;
    }
    case 'flat': return p.filter ? sanitizeSegment(p.filter) || undefined : undefined;
    case 'dark-flat': return p.exposureS === undefined ? undefined : `${num(p.exposureS)}s`;
    default: return undefined;
  }
}

export async function suggest(file: File, section?: Category): Promise<Suggestion> {
  const none: Suggestion = { hasLocation: false, hasObserver: false };
  try {
    const ext = extensionOf(file.name);
    if (!ext) return none;
    const ins = await inspectFile(fileReader(file), file.size, ext);
    if (ins.status !== 'ok' || !('properties' in ins)) return none;
    const category = ins.properties.imageType ? frameTypeOf(ins.properties.imageType) : undefined;
    return { category, group: groupFor(section ?? category ?? 'science', ins.properties), hasLocation: ins.hasLocation, hasObserver: ins.hasObserver };
  } catch {
    return none;
  }
}
