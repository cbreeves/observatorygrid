# Feature flags

Status: **reviewed** (2026-12-09). Builds on `authorization.md` (permissions, roles, `AuthzTable`, its versioned cache, audit, the admin UI and the middleware). Tickets T-025–T-029.

## 1. Goal

**Deploying stops meaning releasing.** Everything merged ships with every deploy, so a feature that isn't ready must be off, and a release is turning its flag on. Concretely:

1. **One rule for the whole UI:** a piece of UI appears only when its feature is **enabled for the user** and the user is **authorized** (holds the permissions it needs). Otherwise it is **absent**: not disabled, not greyed out, not in the DOM. That covers nav items (top nav, a future left nav), admin tabs, profile links, routes (a direct URL gives the not-found page) and buttons.
2. **The same rule on the server:** an API call to a feature that is off for the caller is rejected. Hiding UI is never the protection.
3. **Admins turn defined flags on and off** in a new **Features** tab, for everyone or for chosen roles (a beta), audited, with no deploy. A flag can also serve as a kill switch.

Legal documents are not feature-flagged: they are versioned content (the Researcher Privacy Notice's `-draft` version). A flag may require a document to be in effect before it can be turned on for everyone (§3).

## 2. Flags are declared in code

`api/src/lib/flags.ts` is the registry. The site imports the names from a generated copy (§5), so a flag name that isn't declared cannot be used on either side.

```ts
export const FLAGS = {
  'usage-counting': {
    description: 'Page-view beacon and the public usage collector',
    removeWith: 'T-016',        // the ticket that deletes this flag once fully released
  },
  researchers: {
    description: 'Researcher applications: /researcher, review routes and tab',
    removeWith: 'T-024',
    everyoneRequires: 'researcherNoticeInEffect',   // see §3
  },
} as const;
```

- **Default off.** A declared flag with no stored state is off, so new code ships dark.
- **Each flag names the ticket that removes it.** Once a feature is fully released, that ticket deletes the flag and its checks. Flags are scaffolding, not configuration.
- **Removing a declaration** while a state is stored leaves a stale state. The Features tab lists it for deletion; it has no effect.

## 3. States (stored in `AuthzTable`)

| pk | sk | Attributes |
| --- | --- | --- |
| `FLAG#<name>` | `META` | `state`: `off` \| `roles` \| `everyone`; `roles`: string set (Cognito groups) when `state` is `roles`; `updatedAt`, `updatedBy` |

- **`off`:** nobody.
- **`roles`:** signed-in users in at least one listed role, e.g. a `beta` role holding your test accounts. This is how a feature is tried in production before release.
- **`everyone`:** every visitor, signed in or not, still subject to each route's and each UI item's permissions.

Changes go through `writeWithAudit` (an audit entry plus a `CONFIG/VERSION` bump), so every function's cached copy refreshes within ~10 s, as route requirements do.

**Propagation delay.** A flag change reaches a signed-in caller after the authorizer's cache TTL (`AuthorizerCacheSeconds`, 0 by default) plus about 10 s, because each function instance re-checks the version at most every 10 s and instances disagree meanwhile. The site copes (T-044): when a route behind a flag that `/api/me` reported as on answers 404 `not_found`, the API call helper keeps the nav item and page, retries for about 15 s, and only then re-reads `/api/me`. The Features tab tells admins that changes reach everyone within about 10 seconds.

**Preconditions for `everyone`:** a flag may name a check, `everyoneRequires`, that must pass before it can be set to `everyone`. The admin API refuses otherwise, with the reason. The first such check: `researcherNoticeInEffect` (the API's `RESEARCHER_NOTICE_VERSION` doesn't end in `-draft`). `roles` is allowed without it, so a beta can test against a draft notice.

## 4. Enforcement on the server

**"Enabled for the caller"** is evaluated in one place, `isEnabled(flag, caller)` in `lib/flags.ts`: `off` → no; `everyone` → yes; `roles` → the caller is signed in and in a listed group.

- **Routes behind the authorizer:** the authorizer already loads the cached config, so it also evaluates every flag for the caller. It passes `features` (space-separated, enabled flags only) and `groups` in its context, next to `permissions`. Handlers read flags from the context and need no table access.
- **Public routes** (no authorizer, e.g. `POST /api/usage/view`) evaluate flags themselves through the same cached reader, as an anonymous caller (only `everyone` counts). Only the functions with flagged public routes get read access to `FLAG#` items.
- **Middleware:** a route declares `flag: 'researchers'`. If it is off for the caller, the response is **404 `{ error: 'not_found' }`**, the same as an unknown route, so a disabled feature doesn't reveal that it exists. The check runs before the permission check.
- **Consistency test** (extends T-002's): every `flag:` names a declared flag, and every declared flag is used by at least one route or UI item, or the test fails with "unused flag".

## 5. The site

**What the site knows:**
- **Signed in:** `GET /api/me` returns `{ sub, permissions, features }`, where `features` is what the authorizer computed. It is refreshed with the token (T-007), so a flag turned on for the user's role reaches them as invisibly as a role change.
- **Signed out:** `GET /api/features` (public, on the profile function, `cache-control: max-age=30`) returns the flags that are `everyone`. It knows nothing about the visitor and sets no cookie.
- **Flag names:** `site/src/features/flags.ts`, generated from `api/src/lib/flags.ts` by a script. A test fails if the copy is out of date.

**One rule, one place:** `site/src/features/access.ts`

```ts
type Access = { feature?: FlagName; permission?: string | string[] };   // all must hold
canSee(access): boolean      // enabled for this user AND has every permission
useAccess(access): boolean   // hook form
<Gate access={...}>…</Gate>  // renders children or nothing
```

**Everything that can appear or not is declared in one navigation registry**, `site/src/features/nav.ts`:

```ts
export const NAV: NavItem[] = [
  { id: 'blog',        place: 'top',     to: '/blog',        label: 'Blog' },
  { id: 'researcher',  place: 'left',    to: '/researcher',  label: 'Research Application', access: { feature: 'researchers', permission: 'authenticated' } },
  { id: 'admin',       place: 'top',     to: '/admin',       label: 'Admin',      visibleIfAnyIn: 'admin' },   // shown when any admin tab is
  { id: 'admin.users', place: 'admin',   to: 'users',        label: 'Users',      access: { permission: 'admin' } },
  { id: 'admin.usage', place: 'admin',   to: 'usage',        label: 'Usage',      access: { permission: 'usage:read' } },
  { id: 'admin.researchers', place: 'admin', to: 'researchers', label: 'Researchers', access: { feature: 'researchers', permission: 'researchers:review' } },
  { id: 'admin.features', place: 'admin', to: 'features',   label: 'Features',   access: { permission: 'admin' } },
  { id: 'profile.researcher', place: 'profile', to: '/researcher', label: 'Researcher status', access: { feature: 'researchers' } },
];
```

- **Places:** `top` (the header nav), `left` (the app's left nav), `admin` (admin tabs) and `profile` (profile page links). Adding a place is adding a renderer.
- **The left nav** (decided 2026-12-09) is part of the app page layout (`AppPage`), on every app page; blog pages keep their own sidebar. Its first and only item is **Research Application**. When it has no visible items (signed out, or the `researchers` flag off for the user), it isn't rendered at all, and the page uses the full width with no empty column.
- **A parent is visible if any child is:** the "Admin" link shows if any `admin` item is visible, so a `usage:read`-only user sees Admin with just the Usage tab.
- **Routes use the same entries:** each gated route is wrapped in `<Gate>` with its nav entry's access, and renders the not-found page otherwise. So the link and the URL can't disagree.
- **No hard-coded checks:** components never test `has('admin')` or a flag directly for visibility. A lint-style test greps `site/src` for direct uses outside `features/` and fails.
- **Absent means absent:** a hidden item is not rendered, not just styled hidden. Tests assert it is not in the DOM.

Lazy-loaded chunks (the admin UI) stay lazy: a gated route never imports its chunk unless it is visible.

## 6. Admin: the Features tab and API

**API** (`/api/admin/features`, so the `admin` floor applies; on `AdminFunction`):

| Route | Purpose |
| --- | --- |
| `GET /api/admin/features` | every declared flag: description, `removeWith`, state, roles, last change (who, when), whether `everyoneRequires` currently passes; plus stale stored states |
| `PUT /api/admin/features/{name}` | `{ state: 'off' \| 'roles' \| 'everyone', roles?: string[] }`. Only declared flags; roles must exist; `everyone` refused while `everyoneRequires` fails |
| `DELETE /api/admin/features/{name}` | delete a stale state (a flag no longer declared) |

Every change is audited.

**UI:**
- Features tab: one row per flag with its description and current state.
- A state control: off / roles (with a role picker) / everyone.
- "Last changed by … on …", and the removal ticket.
- A confirmation that names the effect ("Researchers will be visible to everyone", "Usage counting will turn off for everyone").
- `everyone` is disabled with the reason while its precondition fails.
- Stale states are listed for deletion.

## 7. Existing features behind flags

| Flag | Covers |
| --- | --- |
| `usage-counting` | site beacon (T-012); `POST /api/usage/view` (T-011). Not the Usage tab or the read API, which are internal and already gated by `usage:read`. Middleware API counters and feature events are server-side totals, unaffected |
| `researchers` | applicant routes and page (T-017, T-021); review routes and tab (T-018, T-022); the profile link; decision emails follow from decisions, so they need no flag |

The authorization admin UI and the Features tab are not flagged: they are needed to operate flags.

## 8. Releases with flags

- **T-009** (deploy authorization) ships everything merged, with all flags off, and you check that nothing flagged is visible.
- **T-016** becomes: turn `usage-counting` on (`everyone`) and check.
- **T-024** becomes: approve the notice (T-023), deploy, try `researchers` with a `beta` role, then turn it on for `everyone`.
- After a release settles, the `removeWith` ticket deletes the flag.

## 9. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-025 | Flag registry and server enforcement: `lib/flags.ts`, `FLAG#` states, authorizer `features`/`groups` context, middleware `flag:` (404), public-route evaluation, `GET /api/features`, `features` in `/api/me`, consistency test | T-001, T-002, T-003, T-007 | opus |
| T-026 | Site: generated flag names, `canSee`/`useAccess`/`<Gate>`, the navigation registry for top/left/admin/profile places, gated routes, existing nav and admin tabs moved onto it, "no direct checks" test | T-025, T-008 | sonnet |
| T-027 | Admin API: features list, set state, delete stale, `everyoneRequires`, audit | T-025, T-005 | opus |
| T-028 | Admin UI: Features tab | T-027, T-026 | sonnet |
| T-029 | Put existing features behind flags: `usage-counting` (T-011, T-012) and `researchers` (T-017, T-018, T-021) | T-025, T-026, T-018, T-021 | sonnet |
