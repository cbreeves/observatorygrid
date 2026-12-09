// SPDX-License-Identifier: Apache-2.0
import { useCallback, useState } from 'react';

/** The page's query string as state; writes replace the history entry, so Back is not flooded. */
export function useQueryState(): [URLSearchParams, (next: URLSearchParams, keep?: string[]) => void] {
  const [params, setParams] = useState(() => new URLSearchParams(window.location.search));
  const write = useCallback((next: URLSearchParams, keep: string[] = ['tab']) => {
    const current = new URLSearchParams(window.location.search);
    const out = new URLSearchParams(next);
    for (const k of keep) {
      const v = current.get(k);
      if (v !== null) out.set(k, v);
    }
    const query = out.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    setParams(new URLSearchParams(query));
  }, []);
  return [params, write];
}
