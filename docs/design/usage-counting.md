# Usage counting: page views and feature use, without tracking

Status: **reviewed** (2026-12-09; decisions in §8). Tickets T-011–T-016. Builds on the authorization plan (`authorization.md`): the middleware (its §8), the admin UI (its §9) and permissions.

## 1. Goal

See on the back end how the site and app are used: page views per page per day, visits, where visits come from, and how often features are used (registrations, sign-ins, profile changes, API calls by route and outcome). This must keep the Terms and Privacy Policy true as they stand.

## 2. What the Privacy Policy allows (and rules out)

The policy (`site/src/legal/Privacy.tsx`) says:
- "does not use advertising or analytics trackers";
- "We use no analytics, advertising, or tracking cookies";
- IP address and request details are collected for "security, abuse prevention, and troubleshooting, kept in logs for 30 days";
- data is shared only with AWS (hosting) and, if the user chooses, their sign-in provider.

So the design follows one rule: **count, don't track.** We record only totals, such as "/blog/foo was viewed 41 times on 2026-12-09". We never record events that could be put back together into one person's activity. Concretely:
- **No identifiers of any kind:** no cookies, no `localStorage`/`sessionStorage`, no fingerprinting, no user ID or `sub`, no per-browser or per-day hashes.
- **IP address and User-Agent are not used for analytics.** The counting endpoint uses the User-Agent only to drop known bots, then discards it; it never stores or logs either. API Gateway's access log still records every request's IP for security, as the policy already says, and those logs are never used for counting.
- **No third parties.** Everything is same-origin and stays in our AWS account. The CSP stays as it is.
- **Only totals are stored:** daily counters, no individual events. A counter cannot identify anyone, so counters are kept forever and need no account erasure.

This is not a "tracker" in the policy's sense, and it needs no consent banner. It is still honest to say so, so §7 proposes one added paragraph in the policy.

## 3. What gets counted

| Counter | Source | Keyed by |
| --- | --- | --- |
| **Page views** | site beacon on every route change | day, page |
| **Visits** | the first page view after a full page load (a JS variable, not storage) | day, landing page |
| **Referrers** | on visits only: the host name of `document.referrer` if it is another site (`google.com`), never the full URL | day, host |
| **Signed-in share** | page views where the user is signed in (a yes/no flag, never who) | day, page |
| **API use** | the handler middleware, on every API call | day, route key, status class (2xx/4xx/5xx) |
| **Feature events** | explicit `count('signup.completed')` calls in handlers | day, event name |

**Pages are named, not copied.** The beacon sends the route pattern (`/blog/:slug`), plus the slug only for public content (blog posts, guides). The server accepts names only from an allow-list kept in code next to the site's routes, and counts anything else as `other`. So a future page with a private ID in its URL, or a query string, can never end up in a counter.

**Not counted:** unique visitors. Counting them without an identifier isn't possible, and every identifier, even a daily-rotating salted hash of IP and User-Agent, uses the IP for analytics, which the policy rules out. Visits (from full page loads) are the honest stand-in.

**Admins are not counted.** The site sends no beacons while the signed-in user holds `admin`, so your own testing doesn't inflate the numbers.

## 4. How

### Site
- On every route change (a `useLocation` effect), send one `fetch('/api/usage/view', { method: 'POST', keepalive: true, ... })`. Fire and forget: it never blocks or delays navigation, and errors are ignored. `keepalive` lets it finish when the tab closes. `fetch` is used rather than `navigator.sendBeacon` because the API's CSRF header (`x-og-request`) can't be set on a beacon.
- Body: `{ page, entry?, referrerHost?, signedIn }`, at most a few hundred bytes.

### API
- `POST /api/usage/view`: unauthenticated, through the middleware (CSRF header required), with a tight throttle in `api.yaml` (`RouteSettings`). It:
  1. validates the body (allow-listed page, host-name syntax, size);
  2. drops known bots by User-Agent;
  3. increments the day's counters with one `UpdateItem ... ADD n :one` per counter;
  4. answers `204`.
- **Middleware counting:** after each request, `count('api', routeKey, statusClass)`. Plus `count(name)` for feature events, called where they happen (registration confirmed, sign-in by method, MFA turned on, account deleted, ...).
- Counter writes are batched per invocation and never fail the request: on a write error, the request still succeeds and the error is logged.
- **Abuse:** anyone can call the endpoint, so counts can be inflated. The throttle, the allow-list and the bot filter keep that small. Counts are a guide, not billing data.

### Data: new `UsageTable`
Holds no personal data, so it is separate from both authorization and profile data and outside account erasure. Retained, with PITR.

| pk | sk | n |
| --- | --- | --- |
| `DAY#2026-12-09` | `view#/blog/:slug#api-security-foundations` | 41 |
| `DAY#2026-12-09` | `visit#/` | 12 |
| `DAY#2026-12-09` | `ref#google.com` | 5 |
| `DAY#2026-12-09` | `api#PATCH /api/profile#2xx` | 9 |
| `DAY#2026-12-09` | `event#signup.completed` | 2 |

Days are UTC. One `Query` per day returns everything for that day; a 90-day chart is 90 small queries, cached by the admin API.

### Viewing it
- A new permission, **`usage:read`**, separate from `admin`, so usage can be shown to someone without admin rights. The routes are therefore under `/api/usage/`, not `/api/admin/` (whose code floor is `admin`). The bootstrap step creates `usage:read`, grants it to the `admin` role, and maps the read routes to it.
- A separate **`UsageReadFunction`** serves the read routes. The public collector (`POST /api/usage/view`) is its own function, so the public endpoint's role can only increment counters, and the reader's role can only read.
- The admin UI's **Usage** tab (§4.1) shows the counters and the Lambda execution metrics. `/admin` opens for a user with `admin` or `usage:read`, and shows only the tabs their permissions allow.
- **Later observability:** when OpenSearch (or similar) arrives, the table's stream can feed it. The same rules apply there: totals only. The Lambda metrics view is a stopgap until then.

### 4.1 The Usage tab

**Site and app** (the counters):
- Window: last 7 / 30 / 90 / 365 days, or custom dates. Bucket: day, week, or month. Counters are daily, so nothing finer.
- Charts: page views and visits over time. Tables: top pages, top referrer hosts, API calls by route with error rate (4xx, 5xx), feature events. All with totals for the window.

**Lambda execution** (CloudWatch `AWS/Lambda`, read live, nothing stored):
- For each of the API's functions (auth, authorizer, profile, admin, researcher, usage collector, usage reader), per bucket: **invocation count** (`Invocations`, Sum), **average, median and maximum execution time** (`Duration`: Average, p50, Maximum, in ms), and **errors** (`Errors`, Sum).
- Window: last 1 h / 3 h / 12 h / 24 h / 7 d / 30 d, or custom start and end. Bucket: 1 min, 5 min, 15 min, 30 min, 1 h, 6 h, 1 day.
- Not every bucket fits every window. The UI disables a bucket that won't work and says why; the API refuses it with the same reason:
  - CloudWatch keeps 1-minute data for 15 days, 5-minute data for 63 days, and 1-hour data for 455 days. A window that starts further back needs at least that bucket size.
  - At most 1,440 points per series: 24 h at 1 min, 5 days at 5 min, 30 days at 30 min, and so on.
  - Lambda publishes at 1-minute resolution; nothing finer exists.
- An empty bucket means no invocations: the count plots as 0, and execution times show a gap, not 0.
- Times are shown in the browser's time zone; the API speaks UTC.
- Charts: one chart of invocation counts (bars) with errors overlaid, and one of execution time with three lines (average, median, max). A function selector (all, or one). A refresh button; no auto-refresh.

**API:**
- `GET /api/usage/counters?from=&to=&bucket=day|week|month`
- `GET /api/usage/lambda?from=&to=&period=60|300|900|1800|3600|21600|86400&functions=`

Both are behind the authorizer and require `usage:read`, both in the route map and in code. The reader learns the function names from its environment (set in `api.yaml` from the stack's functions), plus its own name from `AWS_LAMBDA_FUNCTION_NAME`, which avoids a template self-reference. It accepts only those names.

**IAM exception:** `cloudwatch:GetMetricData` has no resource-level permissions; AWS accepts only `Resource: "*"`. This is the one approved exception to CLAUDE.md rule 3. It is read-only, granted only to `UsageReadFunction`'s role, and the template says why next to it. The function only queries the `AWS/Lambda` namespace for its known function names, which is enforced in code and tested.

**Charts in the site:** uPlot (MIT, about 50 kB), imported only by the lazy-loaded admin bundle, so other visitors never download it. It draws to a canvas, which the CSP already allows.

## 5. Why not the alternatives

- **Google Analytics, Plausible, Fathom, or any hosted analytics:** third-party sharing and a tracker; it would break the policy and the CSP.
- **CloudFront access logs:** they see only the first load of the single-page app, never in-app navigation, and every line holds an IP. Turning them on for analytics would also mean using IPs for a purpose the policy doesn't list.
- **CloudWatch metrics (Embedded Metric Format) instead of a table:** no extra writes, but each page/route/status combination is a billed custom metric, and data points are kept at most 15 months. DynamoDB counters cost almost nothing at this scale, last forever, and feed the admin UI directly. Lambda logs and metrics stay as they are for operations.
- **A visitor ID in `sessionStorage` to count sessions:** storing anything on the device for analytics is exactly what ePrivacy-style rules need consent for. Visits from full page loads need no storage.

## 6. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-011 | Usage counting API: `UsageTable`, collector function and `POST /api/usage/view` (allow-list, bot filter, throttle), `count()` in the middleware with API and feature-event counters | T-002 | sonnet |
| T-012 | Site usage beacon: route-change `fetch` with `keepalive`, allow-listed page names, visit and referrer host on entry, signed-in flag, none for admins or with GPC/DNT, no storage | T-011, T-007 | sonnet |
| T-013 | Usage read API: `UsageReadFunction`, `GET /api/usage/counters` and `GET /api/usage/lambda` (CloudWatch), `usage:read`, bootstrap seeds | T-003, T-004, T-011 | opus |
| T-014 | Approve the Privacy Policy addition (§7) (human) | — | — |
| T-015 | Admin UI Usage tab: counters and Lambda execution charts, window and bucket selection (§4.1) | T-008, T-013 | sonnet |
| T-016 | Deploy usage counting and the Usage tab, and check (human) | T-009, T-012, T-014, T-015 | — |

## 7. Proposed Privacy Policy addition (for T-014)

Under "What we collect", after the table:

> **Usage counts.** To see how ObservatoryGrid is used, we count page views and feature use in total, for example how many times a page was viewed each day, and which other websites people arrived from (the site's name only). These counts contain no cookies, identifiers, IP addresses, or anything else that links them to you or to your other visits, and they are not shared with anyone.

The sentence "does not use advertising or analytics trackers" stays true and stays as it is. Bump `LEGAL.effective` in `site/src/legal/details.ts`.

## 8. Decisions (2026-12-09)

1. **Global Privacy Control / Do Not Track are honoured:** the site sends no beacon when either is set. Confirmed.
2. **The Privacy Policy mentions usage counts** (§7). Confirmed; the exact wording is approved in T-014.
3. **The Usage tab also shows Lambda execution metrics** (count, average, median, max execution time; errors) with a selectable window and bucket. This is a stopgap until proper observability is added.
