// SPDX-License-Identifier: Apache-2.0
// /dev/ui: every primitive and state from docs/design/ui.md §5–6, for reviews and ticket sessions.
// Registered only in development builds (App.tsx); gallery.test.tsx checks production leaves it out.
import { useRef, useState } from 'react';
import { CheckField, Cluster, Dialog, Field, FieldGroup, Group, PageHeader, Stack, Tabs, Tip, Toolbar, tabDomId } from '../ui';

/** Searched for in the production bundle by gallery.test.tsx; it must never be found there. */
export const GALLERY_MARKER = 'og-ui-gallery';

const Eye = () => (
  <span title="Shown to observers">
    <span aria-hidden="true">👁</span>
    <span className="sr-only"> (shown to observers)</span>
  </span>
);

const ROWS = [
  { name: 'admin', description: 'Full administration', members: 2 },
  { name: 'beta', description: 'Early access to new features', members: 14 },
  { name: 'reviewer', description: 'Reviews researcher applications', members: 3 },
];

export default function UiGallery() {
  const [tab, setTab] = useState('one');
  const [dialog, setDialog] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const [goals, setGoals] = useState('Photometry of eclipsing binaries');
  return (
    <div className="admin" data-gallery={GALLERY_MARKER}>
      <PageHeader
        title="UI gallery"
        description="Development builds only. The primitives of docs/design/ui.md and their states."
        actions={<button type="button" className="button button-secondary">Page action</button>}
      />
      <Stack gap={6}>
        <Stack gap={5} as="section" aria-label="Buttons">
          <h2>Buttons</h2>
          <Cluster gap={2}>
            <button type="button" className="button">Primary</button>
            <button type="button" className="button button-secondary">Secondary</button>
            <button type="button" className="button button-quiet">Quiet</button>
            <button type="button" className="button button-danger">Danger</button>
            <button type="button" className="button" disabled>Disabled</button>
            <button type="button" className="button button-sm">Small</button>
            <button type="button" className="button button-secondary button-sm">Small secondary</button>
            <button type="button" className="link-button">Link button</button>
          </Cluster>
        </Stack>

        <Stack gap={5} as="section" aria-label="Tips">
          <h2>Tips</h2>
          <p>
            Feature flag <Tip term="feature-flag" /> and audit log <Tip term="audit" /> explain themselves on hover, focus or tap; Escape closes.
          </p>
        </Stack>

        <Stack gap={5} as="section" aria-label="Forms">
          <h2>Fields and groups</h2>
          <form onSubmit={(e) => e.preventDefault()}>
            <Group
              title="About your institution"
              actions={<><button type="submit" className="button">Save</button><button type="button" className="button button-secondary">Cancel</button></>}
            >
              <Field id="g-name" label="Institution">
                <input type="text" defaultValue="Example Observatory" />
              </Field>
              <Field id="g-mfa" label="Authenticator code" tip="mfa">
                <input type="text" inputMode="numeric" />
              </Field>
              <Field id="g-dept" label="Department" marker={<Eye />} hint="Shown to observers matched to your requests.">
                <input type="text" />
              </Field>
              <Field id="g-site" label="Website" error="Use a full https:// address.">
                <input type="url" defaultValue="example.test" />
              </Field>
              <Field id="g-kind" label="Kind of institution" marker={<Eye />}>
                <select defaultValue="">
                  <option value="">Choose…</option>
                  <option value="university">University</option>
                </select>
              </Field>
              <Field
                id="g-goals" label="Near-term goals" hint="What you want to observe in the next year."
                count={<span className="field-hint">{goals.length} / 2000</span>}
              >
                <textarea rows={3} value={goals} onChange={(e) => setGoals(e.target.value)} />
              </Field>
              <FieldGroup id="g-areas" legend="Research areas" marker={<Eye />} hint="Choose at least one.">
                <label className="checkbox"><input type="checkbox" defaultChecked /> <span>Variable stars</span></label>
                <label className="checkbox"><input type="checkbox" /> <span>Exoplanet transits</span></label>
              </FieldGroup>
              <FieldGroup id="g-plan" legend="Plan" error="Choose a plan.">
                <label className="checkbox"><input type="radio" name="g-plan" /> <span>Monthly</span></label>
                <label className="checkbox"><input type="radio" name="g-plan" /> <span>Yearly</span></label>
              </FieldGroup>
              <CheckField label="I confirm the information is accurate." hint="Required to submit.">
                <input type="checkbox" />
              </CheckField>
            </Group>
          </form>
          <Group title="Delete account" tone="danger" actions={<button type="button" className="button button-danger">Delete account</button>}>
            <p>A group with the danger tone. Its action is in its own footer.</p>
          </Group>
          <Group title="Group without actions">
            <p className="muted">Just content.</p>
          </Group>
        </Stack>

        <Stack gap={5} as="section" aria-label="Toolbar and table">
          <h2>Toolbar and table</h2>
          <Stack gap={5}>
            <Toolbar end={<button type="button" className="button">New role</button>}>
              <input type="search" aria-label="Search" placeholder="Search" className="control" />
              <select aria-label="Filter" defaultValue="all" className="control">
                <option value="all">All</option>
              </select>
            </Toolbar>
            <div className="table-scroll">
              <table className="table">
                <caption>Roles</caption>
                <thead>
                  <tr><th>Name</th><th>Description</th><th className="num">Members</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {ROWS.map((r) => (
                    <tr key={r.name}>
                      <td>{r.name}</td>
                      <td>{r.description}</td>
                      <td className="num">{r.members}</td>
                      <td>
                        <Cluster gap={1}>
                          <button type="button" className="button button-secondary button-sm">Edit</button>
                          <button type="button" className="button button-danger button-sm">Delete</button>
                        </Cluster>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Stack>
        </Stack>

        <Stack gap={5} as="section" aria-label="Tabs">
          <h2>Tabs</h2>
          <Tabs
            tabs={['one', 'two', 'three'].map((t) => ({ id: t, label: `Tab ${t}` }))}
            selected={tab}
            onSelect={setTab}
            label="Example tabs"
            idPrefix="g-tab"
            panelId="g-tab-panel"
          />
          <div id="g-tab-panel" role="tabpanel" aria-labelledby={tabDomId('g-tab', tab)}>
            <p className="muted">Content of tab {tab}.</p>
          </div>
        </Stack>

        <Stack gap={5} as="section" aria-label="Dialog">
          <h2>Dialog</h2>
          <Cluster>
            <button type="button" className="button button-secondary" onClick={() => setDialog(true)}>Open dialog</button>
          </Cluster>
          {dialog && (
            <Dialog
              title="Delete the role “beta”?"
              onClose={() => setDialog(false)}
              initialFocus={cancel}
              footer={
                <>
                  <button ref={cancel} type="button" className="button button-secondary" onClick={() => setDialog(false)}>Cancel</button>
                  <button type="button" className="button button-danger" onClick={() => setDialog(false)}>Delete role</button>
                </>
              }
            >
              <p>Its 14 members lose the permissions it grants.</p>
              <p className="muted">This can't be undone.</p>
            </Dialog>
          )}
        </Stack>
      </Stack>
    </div>
  );
}
