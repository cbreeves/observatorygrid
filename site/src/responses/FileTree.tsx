// SPDX-License-Identifier: Apache-2.0
// The files of a response by category and group, each with its inspection summary and warnings
// (docs/design/request-responses.md §5, §6). Names only: no download control exists (decision 7).
import { CATEGORY_TEXT, bytesText, fileTree, inspectionText } from './format';
import type { FileView } from './types';

export default function FileTree({ files }: { files: FileView[] }) {
  if (files.length === 0) return <p className="muted">There are no files.</p>;
  return (
    <ul className="file-tree">
      {fileTree(files).map((b) => (
        <li key={b.category}>
          <h3>{CATEGORY_TEXT[b.category] ?? b.category}</h3>
          <ul>
            {b.groups.map((g) => (
              <li key={g.group}>
                {(g.group || g.master) && (
                  <p><strong>{g.group || 'No group'}</strong>{g.master ? ' (master)' : ''} · {g.files.length} file{g.files.length === 1 ? '' : 's'}, {bytesText(g.bytes)}</p>
                )}
                <ul>
                  {g.files.map((f) => (
                    <li key={f.id}>
                      <span className="file-name">{f.name}</span> <span className="muted">{bytesText(f.bytes)} · {inspectionText(f.inspection)}</span>
                      {f.warnings.length > 0 && (
                        <ul className="warnings">
                          {f.warnings.map((w) => <li key={w.code} className="error">{w.message}</li>)}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
