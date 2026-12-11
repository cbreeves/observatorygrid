# Authorization: permissions, roles, route mapping, and the admin UI

Status: **reviewed** (2026-12-09; decisions in §11). Tickets T-001–T-010; usage counting (`usage-counting.md`) continues with T-011–T-016.

## 1. Goals

1. An administrator can, from a UI on the site:
   - create, describe and retire **permissions** (formerly "scopes");
   - create and delete **roles**, and assign permissions to them;
   - find a **user**, add them to or remove them from roles, and grant or revoke permissions directly;
   - **map permissions to API routes** (which permissions a route requires).
2. All of this is dynamic: it lives in DynamoDB (and Cognito, for role membership), and takes effect without a deploy.
3. Only a user holding the `admin` permission can reach the admin API or UI. The first admin is granted by hand.
4. Token processing and authorization are written once and applied to every Lambda that needs them.

## 2. Where we are today

- **Sign-in** is server-side. The auth Lambda signs users in as a confidential client (`ADMIN_USER_PASSWORD_AUTH`, social sign-in through the code flow). It keeps the refresh token in the auth table and gives the browser an HttpOnly session cookie and a 15-minute **JWE** that wraps the Cognito access token.
- **The authorizer** (`api/src/handlers/authorizer.ts`) is an HTTP API REQUEST authorizer with simple responses and no cache (`AuthorizerCacheSeconds: 0`). It decrypts the JWE through KMS (only its role may `kms:Decrypt` with the JWE key), verifies the inner access token, and passes `sub`, `username` and `scope` to the handler. It authenticates but does not authorize: any valid token reaches any protected route.
- **Scopes:** the app client allows only `openid email profile`, and there is no resource server. Tokens from `ADMIN_USER_PASSWORD_AUTH` carry only `scope: aws.cognito.signin.user.admin`, whatever the client allows. Custom OAuth scopes therefore can't express permissions for password users without a pre-token-generation trigger (§7).
- **Cognito groups:** none yet. Access tokens do carry a `cognito:groups` claim when the user is in groups.
- **The site** keeps the JWE in memory. When a call is rejected with a 401 or 403, `call()` in `site/src/auth/AuthContext.tsx` gets a new JWE from `/api/auth/refresh` in the background and retries the call once. The page is not reloaded, and the user sees nothing but the wait.
- The pool is on the **Essentials** tier: access-token customization (pre-token-generation trigger V2) is available if wanted.

## 3. Model

| Term | Meaning | Stored in |
| --- | --- | --- |
| **Permission** | A named capability, e.g. `admin`, `observations:submit`, `telescopes:manage`. Lowercase `resource:action` (or a single word), `^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$`, at most 64 characters. Has a description. | DynamoDB |
| **Role** | A **Cognito group**. Membership is held by Cognito, so it shows in the console and in the token's `cognito:groups`. | Cognito (membership), DynamoDB (its permissions) |
| **Role grant** | Role → permission. | DynamoDB |
| **Direct grant** | User (Cognito `sub`) → permission, for one-off access without a role. | DynamoDB |
| **Default grant** | Permission held by *everyone signed in*, so nobody has to be added to anything (T-055; `observer`, `equipment.md` §2). | DynamoDB |
| **Role exclusion** | Role → permission its members never hold, whatever grants it: a default, a role grant or a direct grant (T-055; `admin` excludes `observer` and `researcher`). | DynamoDB |
| **Route requirement** | API route key (`PATCH /api/profile`) → permissions it requires. All listed permissions are required; one is the normal case. | DynamoDB |

**Effective permissions** of a request = (`authenticated` ∪ default grants ∪ direct grants of `sub` ∪ the role grants of every group in the token's `cognito:groups`) − the exclusions of those groups. An exclusion beats every grant; leaving the excluding role restores what it excluded. (`explainPermissions` in `lib/authz.ts` also says where each permission comes from and which roles exclude it; the Users tab shows that.)

Reserved names:
- `authenticated`: held implicitly by every signed-in user. Mapping a route to it means "any signed-in user". It cannot be granted, default-granted, excluded, created or deleted.
- `admin`: guards the admin API. It always exists and cannot be deleted, default-granted or excluded.

### Rules that keep the system safe from its own data
- **Fail closed.** A route that uses the authorizer and has no requirement is **denied** to everyone, and the admin UI lists it as unmapped. Opening a route is an explicit "map it to `authenticated`".
- **Admin floor in code.** Every `/api/admin/*` route requires `admin`, whatever the table says. The table can add requirements to admin routes but cannot remove `admin`.
- **No self-lockout.** The admin API refuses changes that would leave nobody holding `admin`: deleting the `admin` role or its grant, removing the last admin, or an admin removing their own `admin`. Recovery if it happens anyway: the bootstrap step (§6).
- **No admin without MFA.** Admin routes require TOTP (`admin_needs_mfa`), which a social-only account (Cognito `UserStatus` `EXTERNAL_PROVIDER`: Google, Facebook or Apple sign-in, no password) can never enrol. The admin API refuses (409 `social_only_admin`) to give such a user `admin`, whether through the `admin` role, any role whose grants include `admin`, or a direct grant, and refuses adding `admin` to a role that has social-only members (the response lists them by email). The Users tab disables those choices with the reason. Accounts that already hold admin this way are not changed by the rule; an admin removes the grant by hand.
- **Defaults and exclusions never touch the reserved names.** The admin API refuses `admin` and `authenticated` as a default grant or an exclusion (400 `reserved_permission`), and the evaluation ignores such items if they exist anyway, so stray data can neither make everyone an admin nor lock admins out.
- **A role never both grants and excludes a permission.** Refused either way round (409 `grant_exclude_conflict`); each write also checks, in its transaction, that the other item is still absent, so two concurrent changes cannot create the pair.
- **Retiring a permission** that is still mapped to a route, granted (to a role, a user or everyone) or excluded is refused. The UI lists where it is used, so the admin removes those uses first. Deletes never cascade silently. "Unused" is decided by a consistent count kept in the same transaction as every use (§5, `uses`), not by the eventually consistent index, so a grant committed a moment before cannot be left behind.
- **Deleting a role never drops a member silently.** A member added while a role is being deleted is either reported to the deleter (409 `has_members`) or refused (409 `role_deleting`), never removed with the group unrecorded (§5, the deletion marker).

## 4. Where authorization happens

**Coarse, per route: in the authorizer.** The REQUEST authorizer already receives `routeKey`. After it validates the token it:
1. loads the route requirements and role grants from an in-memory cache (§5), and the caller's user record (one `GetItem`);
2. rejects the token if it was issued before the user's `tokensValidAfter` (§4.1);
3. computes the effective permissions and allows the request only if they include every permission the route requires;
4. passes `sub`, `username` and `permissions` (space-separated) to the handler in the authorizer context.

Reasons to put it there rather than in each Lambda: a denied request never invokes the function, the check cannot be forgotten in a new handler, and only the authorizer needs to read the authorization data.

**Fine-grained: in the handler, through middleware** (§8): defence-in-depth checks of the same permissions (always for admin routes), and resource-level rules ("only the telescope's owner may edit it") that a route map cannot express.

### 4.1 Making changes take effect immediately, invisibly
- Role grants, direct grants and route requirements are read live (cache ≤ 30 s), so they need nothing more.
- **Role membership** is in the token (`cognito:groups`), which can be up to 15 minutes old. When the admin API changes a user's groups, it sets `tokensValidAfter = now` on that user's record. The user's next API call then goes like this:
  1. The authorizer rejects their current token (403). The handler never runs, so nothing has happened yet and the call is safe to repeat.
  2. The site, inside the same `call()`, exchanges the session cookie for a new token (`/api/auth/refresh`). The new token carries the new groups.
  3. The site repeats the original call with the new token, and it succeeds or fails on the user's new permissions.

  **This must be invisible to the user:** no page reload, no sign-in prompt, no message, no lost form input. All they see is that one click takes longer than usual, typically under a second: one refresh plus the repeated call. It happens once per user per change, and nobody else is affected. The session survives.
- Requirements on the site that make this so (ticket T-007):
  - **Retry only rejections by the authorizer.** API Gateway's own 401/403 has the body `{"message":...}` with no `error` field; our handlers' errors always have one. The site refreshes and retries only the former. A 403 from a handler (CSRF, an in-handler permission check, a resource rule) is shown as it is and never repeated, so a request that reached a handler is never sent twice.
  - **The refresh returns the token without waiting for anything else.** Today `accept()` reloads the profile before `refresh()` resolves, which puts a third round trip into the user's wait. The profile reload moves out of the waiting path.
  - **Concurrent calls share one refresh** (already true: `inflight`), so a page that fires several requests at once still refreshes once.
  - **Repeated rejection.** If the repeated call is rejected again, the user lacks the permission. The site shows "You don't have access to this" in place of the action, not a sign-out.
  - **Sign-out only when the session is gone.** The site signs the user out only if the refresh itself fails with 401/404 (as today), which happens after "sign out everywhere" (below), not after a role change.
- The same field gives the admin UI a **"revoke access now"** action for one user, which is just as invisible: their next call picks up their current permissions. A full **"sign out everywhere"** (existing code: Cognito global sign-out plus deleting the user's sessions) is the separate, deliberately visible action. It ends the session, so the user must sign in again.

### 4.2 Authorizer caching
`AuthorizerCacheSeconds` stays 0. If it is ever raised, `$context.routeKey` must be added to the authorizer's identity sources, or a decision for one route is reused for another. The template's parameter description will say so.

### 4.3 What a denial looks like
HTTP API simple responses always turn a denial into a 403 with no body we control, so the site cannot tell "stale token" from "no permission" on the first rejection. It refreshes and repeats the call once (§4.1). If that is rejected too, it shows "You don't have access to this". One extra refresh per genuine denial is acceptable. The alternative, letting denied requests reach the handler to get a better error body, is weaker and is rejected.

## 5. Data (new table: `AuthzTable`)

One table, retained, PITR on, encrypted with the existing data key. It is separate from the auth table, which is disposable ("losing it signs everyone out and nothing else") and has no backups.

**Where each piece lives:**

| Data | Store | Written by |
| --- | --- | --- |
| Which roles exist | Cognito (groups) | admin API (create/delete role) |
| Who is in a role | Cognito (group membership) | admin API |
| A role's permissions | `AuthzTable` `ROLE#…` | admin API |
| A user's direct permissions, `tokensValidAfter` | `AuthzTable` `USER#<sub>` | admin API |
| Name, email preferences, `mfaEnabled` | `ProfileTable` | profile and auth functions |

**Not in the profile table.** The profile function lets users update their own record (`PATCH /api/profile`) and has `UpdateItem` on that table. If grants lived there, one bug in how a profile update is built would let a user grant themselves `admin`. Keeping grants in a table that only the admin function can write, and the authorizer can only read, makes that impossible by IAM rather than by code review.

**Account erasure in the auth function** (§5.1) also writes this table (as does the researcher function, `researcher-applications.md` §5; since T-055 that function may also `GetItem` `ROLE#*` items, to refuse approving an applicant whose role excludes `researcher`, and still writes no grant). Its role (`AuthRole` in `api.yaml`) has narrow rights on `AuthzTable`, none of which can create a grant:

| Right | Limited to | For |
| --- | --- | --- |
| `Query`, `DeleteItem` | partitions `USER#*` | the erased user's direct grants and `tokensValidAfter` |
| `Query` | partitions `AUDIT#*`; indexes `audit-by-actor`, `audit-by-target` | finding the user's audit entries and reading each one |
| `UpdateItem` | partitions `AUDIT#*`, attributes `actorSub`, `targetSub`, `target`, `before`, `after` | pseudonymizing audit entries |
| `Query` | partitions `PERM#*`, `ROLE#*`, `ROUTE#*`, `FLAG#*` | reading the items a deleted admin changed |
| `PartiQLUpdate` | partitions `PERM#*`, `ROLE#*`, `USER#*`, `ROUTE#*`, `FLAG#*`, attributes `createdBy`, `grantedBy`, `updatedBy` | pseudonymizing who wrote them |

The metadata rewrite is a PartiQL `UPDATE` (`dynamodb:PartiQLUpdate`), not `UpdateItem`, on purpose: `UpdateItem` creates the item when it is missing, so with `UpdateItem` on `ROLE#*` the auth function could create a role grant (the authorizer counts any `ROLE#…/PERM#…` item as one). A PartiQL `UPDATE` only edits an existing item; when its `WHERE` matches nothing it fails with `ConditionalCheckFailedException`. `tests/python/test_api_iam.py` checks these rights.

**Not role membership in DynamoDB.** Cognito stays the single record of who is in which group, so the console, the token's `cognito:groups`, and the admin UI always agree. A DynamoDB copy would need keeping in step, and someone editing a group in the console would silently have no effect.

### 5.1 Account erasure
Account deletion (existing `POST /api/auth/account/delete`) moves into one routine, `eraseUser(sub)` in `api/src/lib/erasure.ts`: an ordered list of erasers, each idempotent, so a failed deletion can be retried from the start. Each data store contributes one eraser:
1. Cognito user (global sign-out, delete; this also removes their group memberships) and the email contact: today's steps.
2. Profile and sessions: today's steps.
3. `AuthzTable` `USER#<sub>` items (direct grants, `tokensValidAfter`).
4. Audit log: every entry where the user is actor or target has that `sub` replaced with `deleted-user-<random id>`, the same id across all of that user's entries. Entries identify people only by `sub`, never by email or name (the UI looks names up live), so nothing else needs rewriting. To find the entries without a scan, the audit log is indexed by actor and by target `sub`.
5. What the user wrote as an admin or reviewer: `createdBy`, `grantedBy` and `updatedBy` on `PERM#`, `ROLE#…/PERM#`, `ROLE#…/EXCL#`, `USER#…/PERM#`, `ROUTE#` and `FLAG#` items (`DEFAULTS` items carry no actor), and `reviewerSub` on researcher decisions in other users' partitions (`researcher-applications.md` §6), are rewritten to the same `deleted-user-<id>` as their audit entries. Nothing else on those items changes.

   **Finding them without a scan reuses the `audit-by-actor` index** rather than adding indexes. Every admin change and every review decision is written in the same transaction as its audit entry, with the writer as `actorSub` and the changed item's partition (`PERM#x`, `ROLE#r`, `USER#<sub>`, `ROUTE#…`, `FLAG#…`) or `APPLICATION#<id>` as `target`. So the eraser reads the user's audit entries, queries each target partition (or, for an application, finds it through the applications table's `by-id` index and queries its `#D#` decision items), and rewrites each attribute that still holds the `sub`, with the rewrite conditional on that. Chosen because it is the simplest option: no new attribute, no back-fill step, and no new index (CloudFormation adds at most one index per table per stack update, and an index per attribute would have needed three). Items written by `deploy.py authz-bootstrap` or the local seed carry `bootstrap`/the seed actor, not a person. These erasers run before the audit eraser, while the entries still carry the `sub`; so after a failure part-way, a retry from the start still finds everything.

The erasers run in this order: `USER#` items first (privileges first), then metadata and reviewer decisions, the audit log, the email contact, the profile, the user's own researcher applications, Cognito, and sessions (`ERASERS` in `erasure.ts`, asserted by its test).

A store added later (the observability store) adds its eraser to this list and a test to the erasure tests. The erasure tests check that after `eraseUser`, no store returns anything for that `sub`.

| pk | sk | Attributes |
| --- | --- | --- |
| `PERM#<name>` | `META` | description, createdAt, createdBy, uses (number) |
| `ROLE#<group>` | `META` | deleting (ISO time; only while the role is being deleted) |
| `ROLE#<group>` | `PERM#<name>` | grantedAt, grantedBy |
| `ROLE#<group>` | `EXCL#<name>` | createdAt, createdBy (members never hold `<name>`; T-055) |
| `DEFAULTS` | `PERM#<name>` | grantedAt (every signed-in user holds `<name>`; T-055). No actor: the audit entry records who, and the partition holds no `sub` for erasure to rewrite |
| `USER#<sub>` | `META` | tokensValidAfter |
| `USER#<sub>` | `PERM#<name>` | grantedAt, grantedBy |
| `ROUTE#<routeKey>` | `META` | permissions (string set), updatedAt, updatedBy |
| `CONFIG` | `VERSION` | version (number, incremented on every change to roles/routes/permissions/defaults/exclusions) |
| `AUDIT#<yyyy-mm>` | `<iso time>#<id>` | actor sub, action, target, before, after |

GSI `by-perm` (sk → pk) answers "where is this permission used" for retiring permissions. Index reads are eventually consistent, so it only *lists* the uses; whether there are any is decided by `uses`.

**`uses` (T-052; defaults and exclusions T-055).** The number of role grants, direct grants, default grants, role exclusions and route requirements naming the permission (`authenticated` has no item and is never counted). Every admin transaction that adds or removes one of those does `ADD uses :1` / `:-1` on `PERM#<name>/META` in the same transaction, conditional on `attribute_exists(pk)`; that update replaces the plain `ConditionCheck` that the permission still exists, so a grant of a permission retired meanwhile still cancels. Grant puts are conditional on the grant not existing and deletes on it existing, and a route requirement is changed only if it still holds what was read, so each use is counted exactly once. Removing a use of a permission whose item is already gone moves no count (and creates no item). New permissions start at 0. Retiring deletes `META` only if `attribute_not_exists(uses) OR uses = 0`; a refusal is 409 `in_use` with the count and the uses the index lists. A permission without `uses` (written before T-052 and not yet back-filled) falls back to the index, as before. The back-fill, `deploy.py authz-uses` (also run at the end of `authz-bootstrap`), recounts from strongly consistent scans and writes each count conditionally on the value it read, counting again if an admin change moved it meanwhile. Account erasure deletes a user's direct grants without counting them down (its role cannot update `PERM#` items, §5 above), which can only over-count: the permission cannot be retired until `authz-uses` runs again.

**The role deletion marker (T-052).** Role membership lives in Cognito, which cannot share a transaction with DynamoDB, so deleting a role and adding a member are ordered through a marker on `ROLE#<role>/META`:
1. Deleting checks for members, then sets `deleting = <now>` (conditional: no marker, or a stale one), then checks Cognito for members **again**. Members found → the marker is cleared and the deletion refused (409 `has_members`). Otherwise it deletes the grants with the audit entry (the transaction also checks the marker is still its own), deletes the group, and clears the marker. A second deletion while a fresh marker exists is refused (409 `role_deleting`).
2. Adding a user to a role (`PUT /api/admin/users/{sub}/roles`) reads the marker with a strongly consistent `GetItem` before the Cognito add (409 `role_deleting` if set) and **again after** it. If the role became `deleting` meanwhile, the whole change is undone (the same rollback as §12) and the request fails with 409 `role_deleting`; if the undo fails, 500 `partially_applied` with the manual fix.

Whichever order the two interleave in, the add either happens before the deleter's second check (which sees the member) or its second marker read comes after the marker was set (and it undoes itself). **A marker older than 5 minutes is stale** (`ROLE_DELETING_STALE_MS` in `admin.ts`): a crashed deletion left it, so adds proceed and the next deletion takes it over. A deletion finishes in seconds (the admin function's timeout is 15 s). The researcher approval's add to `researcher` does not read the marker yet (T-052 follow-up).

**Authorizer reads:** one `GetItem CONFIG/VERSION` at most every 10 s. If the version changed, it reloads the route requirements, the role grants and exclusions (by-perm, one query each per permission), and the `DEFAULTS` partition (one strongly consistent query) — small: tens to hundreds of items — and does one `Query USER#<sub>` per request. Defaults and exclusions therefore take effect like role grants: on the next check after the change's version bump, with no `tokensValidAfter`. An exclusion of a permission with no `PERM#` item is not loaded; that cannot happen through the admin API, which refuses unknown permissions and refuses to retire one that is still excluded. KMS decrypt is already one call per request, so this adds a single-digit-millisecond read. The authorizer role gains read-only access to this table and nothing else.

**Audit:** every admin change is written in the same `TransactWriteItems` as the change itself, so no change goes unrecorded. Audit items have no TTL and are never deleted. Only account erasure rewrites them, to pseudonymize a deleted user (§5.1). The audit log stays in DynamoDB; when the observability store arrives, it can be fed from the table's stream, without changing how entries are written.

## 6. Bootstrap ("I'll grant that manually")

New `deploy.py` step, run by you: `python3 infrastructure/deploy.py authz-bootstrap --admin-email you@example.com`. It is idempotent and safe to re-run as lockout recovery. It:
1. creates the Cognito group `admin` if missing;
2. puts `PERM#admin`, the role grant `admin → admin`, and route requirements: `GET/PATCH /api/profile` and `GET /api/me` → `authenticated`, every `/api/admin/*` route → `admin` (found in `api.yaml`, so new admin routes such as `PUT /api/admin/defaults` are mapped automatically); since T-055 also `PERM#observer`, the default grant `DEFAULTS/PERM#observer`, and the exclusions `ROLE#admin/EXCL#observer` and `ROLE#admin/EXCL#researcher` (every signed-in user is an observer; admins are neither observers nor researchers);
3. adds that user to the `admin` group, and sets their `tokensValidAfter`.

Without step 2, fail-closed would lock everyone out of `/api/profile` the moment the authorizer change is deployed. So the bootstrap step ships in the same release as the authorizer change, and the deploy order is: `api`, then `authz-bootstrap`, in one sitting.

## 7. Alternatives considered

- **Cognito resource-server scopes as the permissions.** Rejected. Password sign-in (`ADMIN_USER_PASSWORD_AUTH`) never puts custom scopes in tokens; changes would wait for the next token (≤ 15 min); and the admin would have to keep the app client's allowed scopes in step. Worth revisiting only for machine-to-machine clients (client-credentials grant), where scopes are the right tool. That would be a separate design.
- **Pre-token-generation trigger V2** (available on Essentials) writing permissions into the access token. Rejected for now: it costs a Lambda call on every sign-in and refresh, permissions would still be up to 15 minutes stale, and the authorizer still needs a DynamoDB read for `tokensValidAfter`. It becomes attractive if something other than our authorizer must read permissions from the token.
- **Moving token decryption into every Lambda** (middleware or layer) and dropping the authorizer. Rejected: every function's role would need `kms:Decrypt` on the JWE key, which today only the authorizer has.
- **Role membership in DynamoDB instead of Cognito groups.** Simpler to read, but you asked for roles in Cognito, and groups are visible in the console and the token. Kept in Cognito.

## 8. Middleware and layers

### Recommendation: in-repo middleware, bundled; no Lambda layer
Every handler is bundled by esbuild into one file (`api/build.mjs`), so shared code in `api/src/lib/` is already "applied to every Lambda" at build time, tree-shaken, type-checked, and tested together. A layer would add:
- a second deploy artifact and version: functions pin a layer version ARN, so a layer change means republishing the layer and then updating every function;
- `external` imports in esbuild and a runtime path (`/opt/nodejs`) that local tests don't have;
- no tree-shaking, and a cold-start cost for whatever the layer holds.

Layers pay off for large shared native dependencies, code shared across repositories or languages, or AWS-provided extensions (e.g. the Parameters and Secrets extension). None applies now. Revisit if bundles grow past a few MB or a second repo needs this code.

### The middleware (`api/src/lib/middleware.ts`, ~150 lines, no new dependency)
A small route-table wrapper rather than Middy (MIT, fine licence-wise), because our needs are narrow and the wrapper doubles as the router:

```ts
export const handler = api({
  'GET /api/profile':   { auth: 'authenticated', handle: ({ principal }) => getProfileView(principal.sub) },
  'PATCH /api/profile': { auth: 'authenticated', csrf: true, handle: ({ principal, body }) => patch(principal.sub, body) },
});
// admin handler: api({ ... }, { require: 'admin' })  — every route, in code, on top of the authorizer
```

It provides, in order:
1. **Routing** by `event.routeKey`, with 404 for unknown routes (replaces each handler's `switch`).
2. **Principal**: a typed `{ sub, username, permissions: Set<string>, has(p) }` from the authorizer context. A route that declares `auth` but arrives without authorizer context is refused (500, logged as a misconfigured route).
3. **Permission check**: `require` per route or per handler, checked against the principal. Admin routes always check `admin`.
4. **CSRF**: `assertSameSite` for state-changing cookie or browser routes (`csrf: true`).
5. **Body parsing**: `readJson` once, available as `body`.
6. **Errors**: `HttpError` → JSON, anything else → logged 500 (today's `errorResult`).
7. **Request log line**: route, status, duration, `sub` (never tokens or bodies).

The authorizer stays a separate function and shares `lib/authz.ts` (evaluation, cache) with the admin handler.

**Consistency check in CI:** a test compares the route keys declared in each handler's table with the `RouteKey`s in `api.yaml`, and checks that every route using `JweAuthorizer` declares `auth`. A route that exists in one place but not the other fails `tools/ci.sh`.

## 9. Admin API and UI

### API (`AdminFunction`, `/api/admin/*`, authorizer + code floor `admin`)
| Route | Purpose |
| --- | --- |
| `GET /api/admin/permissions` · `POST` · `PATCH /{name}` · `DELETE /{name}` | list (with usage counts), create, describe, retire |
| `GET /api/admin/roles` · `POST` · `PATCH /{role}` · `DELETE /{role}` | Cognito groups with their permissions; create a group (name, description); edit its description; delete (refused while it has members, and always for `admin`) |
| `PUT /api/admin/roles/{role}/permissions` | set a role's permissions (409 `grant_exclude_conflict` for one the role excludes) |
| `PUT /api/admin/roles/{role}/exclusions` | set the permissions a role excludes (T-055; not `admin` or `authenticated`; 409 `grant_exclude_conflict` for one the role grants). `GET /api/admin/roles` lists each role's `exclusions` and an `everyone` entry with the default grants |
| `PUT /api/admin/defaults` | set the default grants to everyone signed in (T-055; not `admin` or `authenticated`) |
| `GET /api/admin/users?q=` | search by email prefix (Cognito `ListUsers` filter) |
| `GET /api/admin/users/{sub}` | groups, direct permissions, effective permissions, `permissions` (each with its sources and, if excluded, `excludedBy`), MFA status |
| `PUT /api/admin/users/{sub}/roles` · `PUT .../permissions` | set roles (Cognito add/remove + `tokensValidAfter`) and direct grants |
| `POST /api/admin/users/{sub}/revoke` · `POST .../signout` | revoke tokens now; sign out everywhere |
| `GET /api/admin/routes` · `PUT /api/admin/routes/{routeKey}` | API Gateway's actual routes (`GetRoutes`) joined with their requirements, unmapped ones flagged; set requirements |
| `GET /api/admin/audit?month=` | the audit log |

`GET /api/me` (in the profile function, `authenticated`) returns `{ sub, permissions }` so the site knows whether to show the admin link. Hiding the link is a convenience only; the server enforces access.

`AdminRole` gets only the Cognito group calls (`ListGroups`, `CreateGroup`, `DeleteGroup`, `ListUsers`, `ListUsersInGroup`, `AdminListGroupsForUser`, `AdminAddUserToGroup`, `AdminRemoveUserFromGroup`, `AdminGetUser`, `AdminUserGlobalSignOut`) on the user pool, read/write on `AuthzTable`, delete on the auth table's session records (sign out everywhere), and `apigateway:GET` on this API's routes.

### UI (`/admin`, lazy-loaded so other users never download it)
Four tabs: **Permissions**, **Roles**, **Users**, **Routes**, plus **Audit**. Changes are confirmed in a dialog that names their effect ("3 users will gain `observations:submit`"). Lockout-protected actions are disabled with the reason shown.

Defaults and exclusions (T-055): the Roles tab starts with an **Everyone (signed in)** entry (the default grants, with their own review action) and gives each role an **Excludes** list; a permission the role grants can't be excluded there, and the reverse. The Users tab strikes through excluded permissions with "excluded by <role>", and a role change's confirmation says "will lose `observer` (excluded by `admin`)" or "will hold … again". The review API refuses to approve an applicant in a role that excludes `researcher` (409 `excluded`, `researcher-applications.md`), and the Researchers tab shows it and disables Approve. Audit actions: `defaults.set`, `role.exclusions.set`.

## 10. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-001 | Authz table and library: `AuthzTable` in `api.yaml`, `lib/authz.ts` (types, validation, evaluation, cached reads), unit tests | — | opus |
| T-002 | Handler middleware (`lib/middleware.ts`); move profile and auth handlers onto it; route consistency test | — | sonnet |
| T-003 | Authorizer enforcement: route requirements, `tokensValidAfter`, `permissions` context, fail-closed, admin floor, read-only IAM | T-001 | opus |
| T-004 | `deploy.py authz-bootstrap` step and README | T-001 | sonnet |
| T-005 | Admin API: permissions, roles, route mapping, audit, lockout rules | T-001, T-002, T-003 | opus |
| T-006 | Admin API: users (search, roles, direct grants, revoke, sign out everywhere) | T-005 | opus |
| T-007 | `GET /api/me`; site: invisible re-token on authorizer rejection (§4.1: retry only authorizer rejections, refresh without the profile reload in the wait, "no access" after a repeated rejection), with tests | T-002, T-003 | sonnet |
| T-008 | Admin UI (`/admin`): permissions, roles, users, routes, audit | T-005, T-006, T-007 | sonnet |
| T-010 | Account erasure: `eraseUser(sub)` with per-store erasers (§5.1), account deletion moved onto it, audit pseudonymization | T-005 | opus |
| T-009 | Deploy, bootstrap yourself as admin, and check (human) | T-003, T-004, T-008, T-010 | — |

T-003 must not be deployed without T-004 (§6). T-009 deploys them together.

## 11. Decisions (2026-12-09)

1. **Roles are Cognito groups.** Accepted as recommended.
2. **Admin requires MFA.** Accepted as recommended: the authorizer denies `admin` to a user without TOTP enabled (from their profile's `mfaEnabled`, kept in step by the auth Lambda), and the bootstrap step refuses a user without MFA.
3. **Unmapped protected routes are denied.** Accepted as recommended.
4. **Group changes take effect immediately through `tokensValidAfter`,** on the condition that the re-token is invisible to the user: no reload, no prompt, at most a longer wait on one click (§4.1).
5. **The audit log never expires.** No TTL on `AUDIT#` items; they are kept with the table's retention and point-in-time recovery.
6. **Account deletion erases the person from every store** (2026-12-09). This applies to the stores added here and to the observability store planned later (OpenSearch or similar), which will delete a deleted user's records too. For the audit log this means pseudonymization, not deletion (§5.1). The record of what changed, and when, is kept forever; who it was is not. The privacy policy's 30-day promise stays true without changing its wording.

## 12. Admin changes are audited or undone (2026-12-09)

Decided 2026-12-09 ("retry audit, then roll back"; T-050). **No admin or review change takes effect without an audit entry.** Some changes are made in Cognito and recorded in a DynamoDB transaction (the audit entry, `tokensValidAfter`, the version bump). Those two can't share a transaction, so each action uses one of two patterns (code: `api/src/lib/audit-guard.ts`):

**Change, then audit, or undo.** The Cognito change is made first. The audited write is retried (3 attempts, 0.5 s and then 1.5 s apart, about 2 s in all; validation errors and lost conditional races are not retried). If it still fails, the inverse Cognito change is applied and the request fails with 500 `not_applied` ("nothing changed"). If the inverse fails too, an error is logged with what is left (ids and the sub only, never an email, name or username) and the request fails with 500 `partially_applied`, naming the manual fix.

| Action | Cognito change | Inverse |
|---|---|---|
| `role.create` | CreateGroup | DeleteGroup (the group is new and empty) |
| `role.describe` | UpdateGroup | UpdateGroup with the previous description |
| `user.roles.set` | AdminAdd/RemoveUserFromGroup, removals first | remove the groups that were added, then add back the ones removed (less access first), every step tried |
| `researcher.approve` | AdminAddUserToGroup `researcher` | AdminRemoveUserFromGroup, but only if this approval added the role (not if the applicant already held it) and the application is not approved anyway. `tokensValidAfter` and the decision are the retried writes. A lost race (the application changed) is not retried: the role is removed again and the reviewer gets 409 `conflict`; if removing it fails, 409 `conflict_role_added` as before |

**Audit first (pending), then change.** For a change that cannot be undone, the audit entry is written first with `status: "pending"` (retried; if it can't be written, the change is not started: 500 `not_applied`). After the change, the entry is completed (`status: "done"`, with `completedAt`) in the same transaction as the data that goes with it. If the Cognito call fails, the entry is set to `status: "failed"`. If completing it fails, the entry stays `pending` (the log still shows the change) and the request fails with 500 `partially_applied`.

| Action | Why | Completed with |
|---|---|---|
| `user.signout` | a global sign-out can't be undone | `tokensValidAfter`, after the sessions are deleted; if that fails, the fix is to sign the user out again |

Already audit-first, unchanged: `role.delete` writes its audit entry together with deleting the role's grants, then deletes the group. If deleting the group then fails, the role has no permissions (fail closed) and the audit entry exists. The other admin actions (`permission.*`, `role.permissions.set`, `route.permissions.set`, `user.permissions.set`, `user.revoke`, `flag.*`) and `researcher.reject` and `researcher.resubmission.set` touch only DynamoDB and are written in one audited transaction. Entries without `status` are ordinary (complete) entries. The admin audit API returns `status` when it is set.

## 13. Only CloudFront reaches the API (2026-12-10)

Decided for T-126 (source: T-109's follow-up). The API is served at `https://<DomainName>/api/*` through CloudFront, but API Gateway also answers on its default endpoint, `https://<api-id>.execute-api.<region>.amazonaws.com`. A client calling that endpoint directly skips CloudFront and can send any `X-Forwarded-For` it likes. The per-IP limits (the contact form's, `api/src/lib/inbox.ts` `clientIp`) read the address CloudFront appends to that header, so a direct caller could make every request look like it came from a new address. This affects every route, not only contact.

### 13.1 Options compared

| | A. Secret origin header (chosen) | B. Custom API domain, default endpoint disabled |
|---|---|---|
| How | CloudFront adds `x-og-origin-verify: <secret>` to every request it sends to the API origin (an origin custom header). The API middleware refuses any request without a current secret. | An API Gateway custom domain (`api.<DomainName>`) with an ACM certificate, `DisableExecuteApiEndpoint: true`, and CloudFront's API origin pointed at the custom domain. |
| Closes the bypass? | Yes: without the secret, a direct call is refused before routing (403), wherever it comes from. | **No, not on its own.** The custom domain must resolve publicly for CloudFront to reach it, so a client can call `api.<DomainName>` directly and forge the header just the same. It still needs A (or mutual TLS, which CloudFront cannot present to an API Gateway origin). |
| Cost | Nothing new: an SSM Parameter Store standard-tier `String` parameter is free; no new resource is billed. | Custom domains and ACM certificates are free, but the human must add a DNS record and a certificate, and it still needs A. |
| Rotation | `deploy.py origin-rotate` (origin-secret, api, hosting, api): the API accepts the new and the old secret, CloudFront switches, the API drops the old one. No downtime. | Nothing to rotate, but nothing secret either. |
| Deployment | One new step (`origin-secret`, writes the parameter) and two parameters passed by the existing api and hosting steps. First rollout: `origin-secret hosting api`. | A new certificate, domain, mapping and DNS record; a human decision on a new host name. |
| Failure modes | Secret missing or misconfigured in a function: every request refused (fail closed, logged `unconfigured`). CloudFront sending a version the API doesn't accept: every request refused; `deploy.py` refuses to deploy hosting with a version the API stack doesn't accept, and refuses to deploy an API that would refuse what CloudFront sends. A leaked secret: rotate. | DNS or certificate mistakes take the API down; the bypass remains. |

**Decision: A.** It needs no new paid resource and no human decision, closes the bypass on its own, and rotates without downtime. B adds nothing A doesn't already give.

### 13.2 How it works

- **The secret.** The SSM parameter `/observatorygrid/origin-verify` (type `String`, standard tier), written only by `deploy.py origin-secret`: 64 random URL-safe characters from Python's `secrets`, passed to `aws ssm put-parameter` through a private temporary file, so the value is never on a command line, in the repository or in output. Every write is a new parameter version. Never delete the parameter: versions would restart at 1 and the stacks' references would break.
- **Templates.** Neither template holds the value: both resolve it by version at deploy time with a dynamic reference, `{{resolve:ssm:/observatorygrid/origin-verify:<version>}}`. `hosting.yaml` takes `OriginVerifyVersion` and adds the header to the API origin (`OriginCustomHeaders`). `api.yaml` takes `OriginVerifyVersion` and `OriginVerifyPreviousVersion` and sets `ORIGIN_VERIFY` and `ORIGIN_VERIFY_PREVIOUS` on every function behind the HTTP API (not on the authorizer, the scheduled functions or the S3- and state-machine-triggered ones, which receive no HTTP requests). A `String` parameter is used because CloudFormation's `ssm-secure` references are not supported in these properties; the value is visible to account principals that can read the parameter, the distribution's configuration or the functions' configuration, which are the administrators. The threat is the internet, not the account.
- **The check** (`api/src/lib/origin.ts`, called first in `api/src/lib/middleware.ts`): the header must equal `ORIGIN_VERIFY` or, when set, `ORIGIN_VERIFY_PREVIOUS`. The comparison hashes both sides (SHA-256) and compares in constant time against every accepted value. Missing or wrong header: 403 `forbidden`, before routing, so an unknown route looks the same and a direct caller learns nothing about the routes; one log line with the route and the reason (`missing`, `mismatch`, `unconfigured`), never the header or the secret. In Lambda (`AWS_LAMBDA_FUNCTION_NAME` set), a missing, empty or short (< 32 characters) secret refuses every request. Only outside Lambda with `ORIGIN_VERIFY` absent (the unit tests) is the check off.
- **The authorizer** still runs before the function on protected routes (API Gateway invokes it first), so a direct call with a valid token reaches the authorizer and is then refused by the function. A token is needed for that, the same KMS cost applies through CloudFront, and the stage throttling still bounds it, so the authorizer does not repeat the check.
- **`X-Forwarded-For`** is unchanged: once the origin is verified, the right-most entry that is not the immediate peer is CloudFront's view of the client (`clientIp`).
- **Rotation** (`deploy.py origin-rotate`): `origin-secret` writes version N+1; `api` passes `OriginVerifyVersion=N+1` and `OriginVerifyPreviousVersion=N` (the version the hosting stack still sends); `hosting` switches CloudFront to N+1 (CloudFormation waits for the distribution to deploy); `api` again clears the previous version, so N is refused from then on. The api step always passes both parameters: the previous version is set exactly while the hosting stack sends a version other than the latest.
- **Locally** (`local-infra/`), the functions get a fixed non-secret value (`local-infra/generate.py`), and the Vite proxy, which stands in for CloudFront, adds the header (`local-infra/.generated/proxy.json`).
