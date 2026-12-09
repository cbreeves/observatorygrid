// SPDX-License-Identifier: Apache-2.0
import { useHelp } from './HelpContext';

/** The page's Help button: only when an article the visitor may see lists this page. */
export function HelpLink() {
  const help = useHelp();
  const article = help?.forPage[0];
  if (!help || !article) return null;
  return (
    <button
      type="button"
      className="button button-quiet"
      aria-expanded={help.openId !== null}
      aria-controls="help-panel"
      onClick={(e) => (help.openId ? help.close() : help.open(article.id, { opener: e.currentTarget }))}
    >
      Help
    </button>
  );
}
