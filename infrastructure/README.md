# ObservatoryGrid infrastructure

CloudFormation templates for ObservatoryGrid:

| Template | Region | Contents |
| --- | --- | --- |
| `certificate.yaml` | `us-east-1` | ACM certificate for `observatorygrid.space` and `www.observatorygrid.space`, DNS-validated in the existing hosted zone. CloudFront requires its certificate in `us-east-1`. |
| `hosting.yaml` | `us-east-2` | Private, KMS-encrypted, versioned S3 bucket; CloudFront distribution with Origin Access Control, a CSP response-headers policy, and a viewer-request function (www → apex redirect, SPA routing); Route 53 A/AAAA aliases. Routes `/api/*` to the API once `ApiOriginDomainName` is set, adding the origin header `x-og-origin-verify` (from the SSM parameter `/observatorygrid/origin-verify`, version `OriginVerifyVersion`) that the API requires. |
| `email.yaml` | `us-east-2` | SES domain identity (Easy DKIM, `mail.` MAIL FROM), TLS-only configuration set with bounce/complaint suppression, and an opt-in-only contact list for updates. |
| `identity.yaml` | `us-east-2` | Cognito user pool (email sign-in, mail through SES), optional Google/Facebook/Apple federation, and a confidential app client whose secret is kept in Secrets Manager. |
| `artifacts.yaml` | `us-east-2` | Private bucket for packaged Lambda code. |
| `api.yaml` | `us-east-2` | HTTP API, auth/profile/authorizer/usage-collect/admin/researcher/equipment/inbox/requests/costs/costs-fetch/responses/observation-inspect/responses-sweep Lambdas, KMS keys (RSA for JWE, symmetric for data), and DynamoDB tables for profiles, sessions, authorization data, usage counts, researcher applications, observers' equipment, contact messages, science requests, responses to requests and platform costs snapshots. The admin Lambda serves `/api/admin/*` (permissions, roles, users, route requirements, audit; `docs/design/authorization.md` §9; feature flag states, `docs/design/feature-flags.md` §6, using `ResearcherNoticeVersion` for the `researchers` flag's `everyone` precondition). The researcher Lambda serves `/api/researcher/*` (applications; `docs/design/researcher-applications.md` §5); the parameter `ResearcherNoticeVersion` (default `2026-12-09`, the approved notice) is the Researcher Privacy Notice version applications must have accepted (and, while it ends in `-draft`, the admin API refuses to turn `researchers` on for everyone). The equipment Lambda serves `/api/equipment` (observers' inventory, imaging trains, sites and observer profile in `EquipmentTable`, behind the `observers` flag and the `observer` permission; site locations are encrypted with the data key under the context `purpose: site-location`; `docs/design/equipment.md` §6, §7). The inbox Lambda serves the contact form (`POST /api/contact`, public, and `POST /api/contact/me`) and the admin Inbox (`/api/admin/inbox*`, permission `inbox:manage`), storing messages in `InboxTable` (`docs/design/contact-inbox.md` §4, §5); parameters `InboxNotifyAddress` (operations address told about new messages; empty: none), `InboxReplyTo` (Reply-To of acknowledgements and replies; empty: replies are refused) and `InboxIssueRepository` (default `cbreeves/observatorygrid`, the repository issue links must point to). The requests Lambda serves `/api/requests` (researchers create, edit, publish, close and cancel science requests in `RequestsTable`, behind the `requests` flag and the `requests:create` permission) and `GET /api/admin/requests` and `POST /api/admin/requests/{id}/unpublish` (`admin` and `requests:moderate`; unpublishing is audited); an EventBridge rule (`RequestsExpirySchedule`, daily at 00:15 UTC) invokes it to mark published requests whose time has passed as expired (`docs/design/science-requests.md` §3.6, §9). Observers search published requests (`GET /api/requests/search`), see one with a checklist per train–site pair (`GET /api/requests/{id}`), commit, change and withdraw (`/api/requests/{id}/commitments`), list their commitments (`GET /api/requests/committed`) and, only when they match, see the researcher's details (`GET /api/requests/{id}/researcher`); owners see their requests' commitments (`GET /api/requests/{id}/commitments`) (`docs/design/science-requests.md` §6, §7). For that its role may also read observers' equipment partitions and decrypt site locations (`purpose: site-location` only), read display names from `ProfileTable` (GetItem) and read request owners' partitions of `ApplicationsTable` (Query), all read-only. Platform costs (`docs/design/platform-costs.md` §3–§5): an EventBridge rule (`CostsFetchSchedule`, daily at 07:00 UTC) invokes the costs-fetch Lambda, which reads the bill from Cost Explorer (`us-east-1`), the user pool's estimated user count and the month's visits from `UsageTable`, and writes a snapshot to `CostsTable` (`SNAPSHOT / LATEST` and one dated copy a day, 400-day TTL; nothing account-specific). Its role holds the approved exception `ce:GetCostAndUsage` and `ce:GetCostForecast` on `*` (§4), and nothing else on `*`. The costs Lambda serves `GET /api/costs` (any signed-in user, behind the `costs` flag) and may only read `CostsTable`. Responses to requests (`docs/design/request-responses.md` §8): the private `ObservationsBucket` (`observatorygrid-observations-<account>-<region>`), encrypted with its own key `ObservationsKey` (`alias/observatorygrid-observations`), `ResponsesTable`, and three functions with their own roles: `ResponsesFunction` (the responses API of §10 except comments, behind the `responses` flag: observers create a response to their own commitment, accept the Observation License, upload straight to S3 with presigned URLs within their quotas and submit; request owners list submitted responses and mark them received, with no downloads; `requests:moderate` removes a response's files, audited; T-072), `ObservationInspectFunction` (started by the bucket's event for each object under `responses/`; T-074) and `ResponsesSweepFunction` (daily retention sweep, `ResponsesSweepSchedule` at 00:45 UTC; T-074); see "Observations storage" under step 5. |
| `analysis.yaml` | `us-east-2` | Frame analysis (`docs/design/frame-analysis.md` §6): a private VPC (two private subnets, no internet or NAT gateway), S3 and DynamoDB gateway endpoints, `ecr.api`, `ecr.dkr` and `logs` interface endpoints in one Availability Zone, the `observatorygrid-analysis` ECR repository, an ECS cluster (Fargate and Fargate Spot) with the `analyze`, `photometry` and `archive` task definitions and their roles, the `observatorygrid-analysis` state machine, the operator alarm topic and an alarm on failed executions. Imports the observations bucket, its key, `ResponsesTable`, `RequestsTable`, the data key and the analysis-ready function from the API stack. See "9. Frame analysis". |
| `deploy.py` | | Runs the deployment steps below. |

`deploy.py` runs every deployment step below. It uses only the Python standard
library and the AWS CLI, with the `ObservatoryGrid-AdminAccess` profile unless
`AWS_PROFILE` or `--profile` says otherwise. Credentials stay in your local AWS
configuration. Run it from the repository root:

```sh
python3 infrastructure/deploy.py <step> [<step> ...] [options]
```

Steps run in the order given. Each prints the `aws` and `npm` commands it runs,
so the commands themselves live in one place. Keep this README in step with the
script.

| Option | Effect |
| --- | --- |
| `--dry-run` | Print the commands that would change anything (deploys, uploads, local builds) without running them. Read-only lookups still run. |
| `--review` | Create each change set without executing it (`--no-execute-changeset`), for review in the console. |
| `--admin-email` | The user `authz-bootstrap` makes an admin (required for that step; it does not support `--review`, and neither do `authz-uses`, `costs-fetch` and `origin-secret`). |
| `--wait` | Wait for SES verification (up to `--wait-minutes`, default 30). |
| `--image-tag` | The analysis image (full git SHA) the `analysis` step deploys; default: the checked-out commit's, if `analysis-image` pushed it. |
| `--operator-email` | The address the `analysis` step subscribes to the operator alarm topic (`''` removes it). |

`python3 infrastructure/deploy.py lint` validates the templates with `cfn-lint`,
ignoring W3002 (`api.yaml`'s local code paths, which the `api` step packages).

## Deploy

```sh
python3 infrastructure/deploy.py certificate hosting
```

`certificate` looks up the public hosted zone for `observatorygrid.space` and
stops if it cannot find one, then deploys the certificate in `us-east-1`.
`hosting` reads the certificate ARN from that stack. It also passes the API
stack's origin once that stack exists, with the origin secret's latest version
(see "Origin secret" under step 5); otherwise `/api/*` routing and the header
keep their current setting.

## Publish the site

```sh
python3 infrastructure/deploy.py site
```

This runs `npm ci` and the build in `site/`, syncs `site/dist/` to the bucket
with `--delete`, and invalidates `/*`. `foundation` runs `certificate hosting
site` in one go.

The site is a React single-page app. The viewer-request function serves
`/index.html` for page routes, and the app's router renders the page or its
own not-found view.

## Application stacks

The application adds registration and sign-in (email/password on the site's
own pages, or Google, Facebook, or Apple), a profile page, and an email opt-in.
Deploy in this order. Each step builds on the exports of the one before.
`app` runs `email identity artifacts api hosting site`; with `--wait` it
pauses for SES verification before `identity`.

```sh
python3 infrastructure/deploy.py origin-secret
python3 infrastructure/deploy.py app --wait
```

`origin-secret` runs once, before the first `api` step (see "Origin secret"
under step 5).

### 1. Email (SES)

```sh
python3 infrastructure/deploy.py email
python3 infrastructure/deploy.py email-status --wait   # until DKIM verifies, usually minutes
```

#### SES production access (one-time, before opening registration)

A new account's SES is in the **sandbox** in `us-east-2`: it sends only to
verified addresses, 200 a day. Cognito sends through SES (`DEVELOPER` mode), so
until production access is granted **email/password sign-ups never receive
their verification code**. The user stays `UNCONFIRMED`, and SES shows nothing
sent. Social sign-ins are unaffected because the provider has already verified
the address. `email-status` prints a warning while the account is in the sandbox.

Request access in the SES console (Account dashboard → Request production
access), or:

```sh
aws sesv2 put-account-details --region us-east-2 \
  --production-access-enabled --mail-type TRANSACTIONAL \
  --website-url https://observatorygrid.space \
  --use-case-description "Account verification codes, password resets and opt-in updates for observatorygrid.space users; bounces and complaints are suppressed by the configuration set."
aws sesv2 get-account --region us-east-2 --query ProductionAccessEnabled   # true once approved
```

AWS reviews the request, usually within a day. To test registration before
then, verify the test recipient (`aws sesv2 create-email-identity --region
us-east-2 --email-identity you@example.com`, then click the link AWS sends) and
sign up again.

The apex MX and SPF records belong to Google Workspace and are not changed. The
existing SPF already includes `amazonses.com`. A DMARC record is not created;
add `_dmarc` when you are ready, since it affects Google-sent mail too.

### 2. Social providers (optional, any subset)

Create each provider's app first. Use this redirect URI for all of them (the
`identity` step prints it, and it is the identity stack's `SocialRedirectUri`
output):
`https://observatorygrid.auth.us-east-2.amazoncognito.com/oauth2/idpresponse`.

| Provider | Console setup | Secret to store in `us-east-2` |
| --- | --- | --- |
| Google | Google Cloud → APIs & Services → Credentials → OAuth client ID (Web). Authorized JavaScript origin: `https://observatorygrid.auth.us-east-2.amazoncognito.com`. | `observatorygrid/idp/google` with key `client_secret` |
| Facebook | Meta for Developers → app with Facebook Login. Valid OAuth redirect URI as above; App domain `amazoncognito.com`. | `observatorygrid/idp/facebook` with key `client_secret` (the app secret) |
| Apple | Apple Developer → Identifiers → Services ID with Sign in with Apple; return URL as above, domain `observatorygrid.auth.us-east-2.amazoncognito.com`. Create a Sign in with Apple key (.p8). Requires a paid developer account. | `observatorygrid/idp/apple` with key `private_key` (the .p8 contents) |

```sh
aws secretsmanager create-secret --region us-east-2 --name observatorygrid/idp/google \
  --secret-string '{"client_secret":"<from Google>"}'
```

### 3. Identity (Cognito)

```sh
python3 infrastructure/deploy.py identity
```

The step refuses to run until SES is verified for sending (add `--wait` to
wait). With no provider options, social providers keep their current setting
(off when the stack is first created). To turn one on, pass its IDs; the step
checks that its secret exists first:

```sh
python3 infrastructure/deploy.py identity --google-client-id <id>
python3 infrastructure/deploy.py identity --facebook-app-id <id>
python3 infrastructure/deploy.py identity --apple-services-id <id> --apple-team-id <team> --apple-key-id <key>
python3 infrastructure/deploy.py identity --disable-provider facebook
```

Changing providers needs no API redeploy: the auth Lambda reads the app
client's enabled providers from Cognito (cached for five minutes) and shows a
button for each. Stacks deployed before this change import the old
`observatorygrid-enabled-providers` export, which the identity template no
longer defines; `identity` refuses to run until `api` has been redeployed once.

`--cognito-domain-prefix` (template default `observatorygrid`) must be
globally unused. If it is taken, the redirect URIs above change with it.

The user pool has deletion protection and `DeletionPolicy: Retain`. Changing
`UsernameAttributes` or the schema replaces the pool and every account in it.

### 4. Artifacts bucket

```sh
python3 infrastructure/deploy.py artifacts
```

### 5. API

```sh
python3 infrastructure/deploy.py api
```

This runs `npm ci`, the tests, and the esbuild bundle in `api/`, packages
`api.yaml` into the artifacts bucket (`api/dist/api.packaged.yaml`), and
deploys it with `CAPABILITY_IAM`. It always passes `ResearcherNoticeVersion`,
read from `site/src/legal/researcherNotice.ts`, because the stack would
otherwise keep its previous value and refuse applications made under the
site's notice. The packaged template is larger than
CloudFormation's 51,200-byte inline limit, so the deploy stages it in the same
bucket under `templates/api/`. `--authorizer-cache-seconds` sets how long
API Gateway caches authorizer results (template default 0).

`--inbox-notify-address ADDRESS` and `--inbox-reply-to ADDRESS` set the
contact Inbox's `InboxNotifyAddress` (emailed, at most every 10 minutes, the
topic and a link when a message arrives) and `InboxReplyTo` (the Reply-To of
acknowledgements and admin replies, where senders' answers arrive). Each is
passed only when given, so later deploys keep the stack's values; `''` clears
one. On the first deploy both default to empty: no notifications, and admin
replies are refused until `InboxReplyTo` is set. Both must be addresses SES
may send to (in the SES sandbox, verified ones). Everything the contact
routes do is behind the `contact` flag.

Once the analysis stack exists (step 9), the step also passes its
`StateMachineArn` as `AnalysisStateMachineArn`, which gives `ResponsesFunction`
`states:StartExecution` on that state machine and `states:StopExecution` on its
executions only (`ResponsesStartAnalysis`; submit starts a response's analysis,
an admin's re-run starts another, moderation removal stops a running one) and
sets its `ANALYSIS_STATE_MACHINE_ARN`. Without the stack the parameter keeps its
value (empty: no policy, and submitted responses stay `submitted`). The API stack
exports `observatorygrid-observations-bucket`,
`observatorygrid-observations-key-arn`, `observatorygrid-responses-table-arn`,
`observatorygrid-responses-table-name`, `observatorygrid-data-key-arn` and
`observatorygrid-analysis-ready-function-arn` for the analysis stack, so it must
be deployed (once, and again whenever an export is added) before that stack.

`AnalysisReadyFunction` (T-082) sends the request owner's "analysis ready" email
(a link only, once per response). Only the analysis stack's state machine invokes
it, through its role's `lambda:InvokeFunction` on the exported ARN; the function
has no resource policy. Its role reads and updates the response item
(`ResponsesTable`, `REQ#` partitions), reads the request and the owner's profile,
and sends through the SES identity and configuration set. Before the email it
stores the response's request-fit report and header-consistency findings
(`analysisReport`, T-100, `docs/design/frame-analysis.md` §3.5): its role also
queries the response's `ANALYSIS#` rows (`dynamodb:Query` on `ResponsesTable`,
`REQ#` partitions, no index).

#### Origin secret (only CloudFront reaches the API)

The API refuses every request that doesn't carry the header CloudFront adds,
`x-og-origin-verify`, so a client calling the default
`<api-id>.execute-api.<region>.amazonaws.com` endpoint directly is refused (403)
and cannot forge the `X-Forwarded-For` address the per-IP limits read
(`docs/design/authorization.md` §13). The secret is the SSM parameter
`/observatorygrid/origin-verify` (type `String`, standard tier, free). Both
stacks resolve it by version at deploy time; it is never in a template, a
command line or the output.

```sh
python3 infrastructure/deploy.py origin-secret
```

writes 64 random characters as a new version of the parameter (creating it
the first time), from a private temporary file. It prints only the version.
On its own it changes nothing: stacks keep the version they were deployed
with. Never delete the parameter (versions would restart at 1).

The `api` step always passes `OriginVerifyVersion` (the parameter's latest
version) and `OriginVerifyPreviousVersion` (the version CloudFront still sends,
while that differs; otherwise empty). Every function behind the HTTP API gets
the values as `ORIGIN_VERIFY` and `ORIGIN_VERIFY_PREVIOUS`. The `hosting` step
passes the latest version as its `OriginVerifyVersion`. Two guards keep the
two sides in agreement:

- `hosting` refuses to send a version the API stack doesn't accept yet (run
  `api` first);
- `api` refuses while CloudFront routes `/api/*` without sending a header at
  all, since the API would then refuse every request (run `hosting` first).

**First rollout** (an API stack and a distribution that predate the header):

```sh
python3 infrastructure/deploy.py origin-secret hosting api
```

`hosting` starts sending the header (the old API ignores it), then `api`
starts requiring it. A fresh environment needs only `origin-secret` before
`app`.

**Rotation** (any time, and at once if the value may have leaked):

```sh
python3 infrastructure/deploy.py origin-rotate
```

runs `origin-secret api hosting api`: the API accepts the new and the old
secret, CloudFront switches to the new one (CloudFormation waits until the
distribution is deployed), and the API stops accepting the old one. Nothing is
refused along the way. If it stops part way, run the remaining steps
(`api hosting api`, or the ones left); the guards say which one is next.

**Check after deploying** (replace the id with the stack's `ApiOriginDomainName`
output): `curl -s -o /dev/null -w '%{http_code}\n'
https://<api-id>.execute-api.us-east-2.amazonaws.com/api/auth/providers` prints
`403`, and the same path on `https://observatorygrid.space` answers `200`. The
functions log refused requests as `Request refused: origin not verified` with
the route and the reason (`missing`, `mismatch` or `unconfigured`), never the
header.

#### Observations storage (responses to science requests)

The API stack also holds the storage and the API for responses
(`docs/design/request-responses.md` §4, §8, §10), unreachable until the
`responses` flag is turned on:

- `ObservationsBucket`, named `observatorygrid-observations-<account>-<region>`:
  all public access blocked, `BucketOwnerEnforced`, versioning off, default
  SSE-KMS with `ObservationsKey` and an S3 Bucket Key, a bucket policy that only
  denies non-TLS requests (no deny-unencrypted statement: the default encryption
  covers presigned `PUT`s), objects in S3 Standard (no Intelligent-Tiering; the
  archive task, T-083, moves each response to one Glacier Instant Retrieval
  object), a lifecycle rule aborting incomplete multipart uploads after 7 days,
  CORS for `PUT` only from `https://<DomainName>` (headers `Content-Type`,
  `Content-Length`; exposes `ETag`; max age 3600), and an event notification to
  `ObservationInspectFunction` for objects created under `responses/`. The bucket
  and key are retained when the stack is deleted.
- `ObservationsKey` (`alias/observatorygrid-observations`, rotation on): the key
  policy grants the account root (IAM administration), `ResponsesRole`
  (`kms:GenerateDataKey`, `kms:Decrypt`) and `ObservationInspectRole`
  (`kms:Decrypt`), each only via S3 and only for this bucket's encryption
  context. The sweep deletes objects and needs no key.
- `ResponsesTable` (`pk`/`sk`; GSIs `by-observer` and `by-retention`; data key,
  point-in-time recovery for 30 days, deletion protection, retained).
- `ResponsesRole`, `ObservationInspectRole`, `ResponsesSweepRole`: S3 only on
  `<bucket>/responses/*` (the sweep's and the API's `s3:ListBucket` only for
  the prefix `responses/`: the API's `ObservationList` lets it tell a missing
  upload from a forbidden one, T-124), `ResponsesTable` in `REQ#`/`OBS#` partitions, `RequestsTable`
  read-only (except `ResponsesRole`'s update of one attribute, a commitment's
  `responses` count, on submit), SES only through the domain identity and
  configuration set. `ResponsesRole` also reads display names from
  `ProfileTable` (GetItem) and request owners' partitions of
  `ApplicationsTable` (Query), for the grantees the license names, and puts
  audit entries (`AUDIT#` items, fixed attributes) when a response is removed.
  `ResponsesSweepRole` also reads the request owner's email address from
  `ProfileTable` (GetItem) for the retention warning. Their
  key access is in two separate `AWS::IAM::Policy` resources
  (`ResponsesKeyAccess`, `ObservationInspectKeyAccess`), because the key policy
  names the roles. Presigned upload URLs are signed with `ResponsesRole`, so its
  policy is exactly what the URLs can do.
- `ResponsesFunction` serves the sixteen responses routes through
  `ResponsesIntegration` (all behind `JweAuthorizer` and the `responses` flag).
  A response's id is `<requestId>.<responseId>`. Uploads reserve their
  declared size against the observer's 1 TB and the response's 200 GB in one
  conditional transaction (`OBS#<sub> / QUOTA` and the response's counters),
  are settled against `HeadObject` on completion and released on abort.
  `ObservationInspectFunction` reads only byte ranges of each new object
  (headers, magic bytes, a zip's directory) and stores the inspection and its
  warnings on the file item, or on the upload reservation when the object
  arrives before the upload is completed (T-074). `ResponsesSweepFunction`
  (`ResponsesSweepSchedule`, daily at 00:45 UTC) reads the `by-retention`
  index: it releases upload reservations older than 8 days, emails a request's
  owner once 30 days before its responses' files are deleted, and at the end
  deletes the objects under each response's prefix and marks it
  `files-expired`. Weekly per observer (quota items are in the same index,
  bucket `QUOTA`), it recomputes the quota counters from the observer's file
  and upload items, finding their responses with `by-observer`
  (`ObserverIndex`, T-124). `RequestsRole` may set `retainUntil` and `retainBucket`
  (only) on a request's responses when the request is closed, cancelled or
  expires (Query with those attributes and UpdateItem of them, `REQ#`
  partitions).
- Account erasure (`AuthRole`) deletes the responses to a deleted
  researcher's requests and a deleted observer's unsubmitted responses (S3
  `DeleteObject` and `AbortMultipartUpload` on `<bucket>/responses/*`, no
  reads, no key access), pseudonymizes `observerSub` and `observerName` on
  their submitted ones (PartiQL UPDATE of those two attributes), releases
  other observers' quota counters and deletes the quota item.

The first deploy that adds these needs nothing new from the human beyond the
usual review. With `api --review` (or `--dry-run`) the step prints what to check
in the change set:

- `ObservationsBucket` is an **Add** (never Modify or Replace), with the settings
  above; a name collision fails the deploy, since bucket names are global.
- `ObservationsBucketPolicy` holds only the `RequireTLS` deny.
- `ObservationsKey`'s policy names only the account root, `ResponsesRole` and
  `ObservationInspectRole`, via S3 and this bucket.
- `ResponsesTable` is new and no existing table shows **Replacement**.
- The three roles and the two key policies have no `*` action or resource.
- With T-072: the sixteen responses routes, `ResponsesIntegration` and
  `ResponsesInvokePermission` are **Add**; `ResponsesRole` and `AuthRole` are
  **Modify** (the statements above), and `ResponsesFunction` and `AuthFunction`
  gain environment variables. Then run `authz-bootstrap` again (step 2 below)
  so the route map holds the new routes; until then the authorizer refuses
  them, and with the flag off the function answers 404.
- With T-124: `ResponsesRole` gains `ObservationList` (`s3:ListBucket` on the
  observations bucket, condition `s3:prefix` = `responses/*`) and
  `ResponsesSweepRole` gains `ObserverIndex` (`dynamodb:Query` on
  `ResponsesTable/index/by-observer`); both are **Modify**, with no `*` action
  or resource.
- `ResponsesStartAnalysis` (only once the analysis stack exists) allows
  `states:StartExecution` on the `observatorygrid-analysis` state machine and
  `states:StopExecution` on its executions only, and the exports for the
  analysis stack are new.
- With T-082: `ResponsesAnalysisRoute` (`GET /api/responses/{id}/analysis`),
  `ResponsesAnalysisRerunRoute` (`POST /api/responses/{id}/analysis/rerun`),
  `AnalysisReadyFunction`, `AnalysisReadyRole`, `AnalysisReadyLogGroup` and the
  export `observatorygrid-analysis-ready-function-arn` are **Add**. Run
  `authz-bootstrap` again so the route map holds the two routes.
- With T-104 (photometry): `ResponsesPhotometryRoute`
  (`GET /api/responses/{id}/photometry`) and the exports
  `observatorygrid-requests-table-arn` and `observatorygrid-requests-table-name`
  (for the analysis stack's photometry task) are **Add**. Run `authz-bootstrap`
  again so the route map holds the route.
- With T-100: `AnalysisReadyRole` is a **Modify** (`dynamodb:Query` added to its
  `Responses` statement, still `REQ#` partitions only) and so is
  `AnalysisReadyFunction` (512 MB, 50 s timeout).

### 6. Route `/api/*` through CloudFront

```sh
python3 infrastructure/deploy.py hosting site
```

Now that the API stack exists, `hosting` passes its origin domain and the
origin secret's version, and the distribution gains the `/api/*` behavior,
which adds the `x-og-origin-verify` header to every API request.

### 7. Authorization bootstrap

```sh
python3 infrastructure/deploy.py authz-bootstrap --admin-email you@example.com
```

Run it right after the `api` step that ships the authorizer enforcement
(T-003): until the route requirements exist, the authorizer denies every
protected route. Run it again after an `api` deploy that adds routes it seeds
(such as the usage read routes, the researcher application routes, or the contact and Inbox routes), and whenever you are locked out of the admin
screens. It is idempotent, and `--dry-run` prints its changes without making
them (the lookups still run).

The user must already exist, be confirmed, and have TOTP MFA enabled
(`UserMFASettingList` contains `SOFTWARE_TOKEN_MFA`); otherwise the step stops
and says what to do. It reads the table name from the API stack's
`AuthzTableName` output and the user pool from the identity stack, then:

1. creates the Cognito groups `admin` and `researcher` if missing;
2. puts, without overwriting anything that exists (`attribute_not_exists(pk)`):
   `PERM#admin`, the role grant `admin → admin`, `GET /api/profile`,
   `PATCH /api/profile` and `GET /api/me` → `authenticated`, and every
   `/api/admin/*` route in `api.yaml` → `admin`; and `PERM#usage:read`, the
   role grant `admin → usage:read`, and `GET /api/usage/counters` and
   `GET /api/usage/lambda` → `usage:read` (`docs/design/usage-counting.md` §4);
   and `PERM#researcher` with the role grant `researcher → researcher`,
   `PERM#researchers:review` with the role grant `admin → researchers:review`,
   and the four applicant routes `GET`, `POST` and `PUT /api/researcher/application`
   and `POST /api/researcher/application/withdraw` → `authenticated`, and the
   five review routes `GET /api/researcher-applications`,
   `GET /api/researcher-applications/{id}`,
   `POST /api/researcher-applications/{id}/decision`,
   `POST /api/researcher-applications/{id}/email-preview` and
   `PUT /api/researcher-applications/{id}/resubmission` → `researchers:review`
   (`docs/design/researcher-applications.md` §4, §5); and `PERM#observer`
   ("Observer: records equipment and can be matched to requests"), the default
   grant `DEFAULTS / PERM#observer` (every signed-in user is an observer), and
   the exclusions `ROLE#admin / EXCL#observer` and `ROLE#admin / EXCL#researcher`
   (admins are neither observers nor researchers; `docs/design/equipment.md` §2),
   and the eleven equipment routes `GET /api/equipment`, `POST`, `PUT` and
   `DELETE` on `/api/equipment/items/{id}`, `/api/equipment/trains/{id}` and
   `/api/equipment/sites/{id}`, and `PUT /api/equipment/profile` → `observer`
   (`docs/design/equipment.md` §7); `PERM#requests:create` with the role
   grant `researcher → requests:create`, `PERM#requests:moderate` with the role
   grant `admin → requests:moderate`, and the eight researcher request routes
   `GET /api/requests/mine`, `POST /api/requests`, `PUT` and `DELETE
   /api/requests/{id}`, `POST /api/requests/{id}/publish`, `/close` and
   `/cancel`, and `GET /api/requests/{id}/commitments` → `requests:create`;
   the six observer request routes `GET /api/requests/search`,
   `GET /api/requests/committed`, `POST` and `PUT /api/requests/{id}/commitments`,
   `POST /api/requests/{id}/commitments/withdraw` and
   `GET /api/requests/{id}/researcher` → `observer`; and
   `GET /api/requests/{id}` → `authenticated` (it serves the owner and observers;
   the requests function decides) (the two moderation routes are under
   `/api/admin`, so they get `admin` with the others above;
   `docs/design/science-requests.md` §6, §7, §9). An AuthzTable bootstrapped
   before T-064 keeps `GET /api/requests/{id}` → `requests:create` (the bootstrap
   only puts missing items): change it to `authenticated` in the admin Routes tab; and `POST /api/contact/me` → `authenticated`,
   and `PERM#inbox:manage` with the role grant `admin → inbox:manage`, and the
   six Inbox routes `GET /api/admin/inbox`, `GET /api/admin/inbox/count`,
   `GET /api/admin/inbox/{id}`, `PUT /api/admin/inbox/{id}`,
   `POST /api/admin/inbox/{id}/replies` and `PUT /api/admin/inbox/{id}/issue`
   → `inbox:manage` instead of `admin` (the authorizer adds `admin` and MFA to
   every `/api/admin/*` route; `docs/design/contact-inbox.md` §4); and
   `GET /api/costs` → `authenticated` (`docs/design/platform-costs.md` §5); and
   the responses routes (`docs/design/request-responses.md` §10): the thirteen
   observer routes `POST /api/requests/{id}/responses`,
   `GET /api/responses/mine`, `PUT` and `DELETE /api/responses/{id}`,
   `POST /api/responses/{id}/license`, `/uploads` and `/submit`,
   `POST` and `GET /api/responses/{id}/uploads/{uid}/parts`,
   `POST /api/responses/{id}/uploads/{uid}/complete`,
   `DELETE /api/responses/{id}/uploads/{uid}`,
   `DELETE /api/responses/{id}/files/{fid}` and its "Check again"
   `POST /api/responses/{id}/files/{fid}/inspect` (T-125) → `observer`;
   `GET /api/requests/{id}/responses` and `POST /api/responses/{id}/received`
   → `requests:create`; `GET /api/responses/{id}`, its analysis rows
   (`GET /api/responses/{id}/analysis`) and the three comment routes
   (`GET`/`POST /api/responses/{id}/comments`, `DELETE …/comments/{cid}`) →
   `authenticated`, as is its light curve (`GET /api/responses/{id}/photometry`,
   T-104) (they serve the observer, the request owner and, for
   deleting, admins with `requests:moderate`; the responses function decides); and
   `POST /api/responses/{id}/remove` and `POST /api/responses/{id}/analysis/rerun`
   → `requests:moderate`. `GET /api/admin/requests/{id}/responses` (a request's responses as metadata, for the admin Requests tab) is under `/api/admin`, so it requires `admin` like the other moderation routes.
   `POST /api/contact` is public and needs no requirement;
3. adds the user to `admin`, sets their `tokensValidAfter` to now, writes an
   audit entry (actor `bootstrap`) and increments `CONFIG/VERSION`;
4. recounts each permission's uses, as `authz-uses` does (below). The
   permissions it puts carry their count already (`uses`); this step counts
   the grants it added to a table that had them.

A second run changes nothing except a new audit entry, the version, and
`tokensValidAfter`. Design: `docs/design/authorization.md` §6.

#### Use counts (`authz-uses`)

```sh
python3 infrastructure/deploy.py authz-uses
```

Every permission item (`PERM#<name>` / `META`) keeps `uses`: the number of
role grants, direct grants, default grants (`DEFAULTS`), role exclusions
(`ROLE#<role>` / `EXCL#<name>`) and route requirements that name it. The admin API
moves it in the same transaction as each of those changes, and retires a
permission only while it is 0 (`docs/design/authorization.md` §5). This step
sets it from the data: a strongly consistent `scan` of the permissions, then
one of the grants, defaults, exclusions and route requirements, then a conditional `update-item`
(`SET #uses = :n`, only if `uses` is still what was read) for each count that
is wrong. If an admin changes a permission's uses meanwhile, it counts again.
It is idempotent and safe to run while the admin API is in use; `--dry-run`
prints what it would do and runs nothing (not even the scans).

Run it once after the `api` deploy that introduces use counts (T-052), and
whenever a retirement is refused with uses that no longer exist (for example
after account erasure removed a deleted user's direct grants, which it does
not count down).

### 8. Platform costs fetch (`costs-fetch`)

```sh
python3 infrastructure/deploy.py costs-fetch
```

The costs-fetch Lambda runs by itself every day at 07:00 UTC
(`CostsFetchSchedule`). This step invokes it once now, for example right
after the `api` deploy that adds it, so `GET /api/costs` has a snapshot
before the next morning (until the first fetch it answers 503
`not_yet_available`). It reads the function name from the API stack's
`CostsFetchFunctionName` output, runs `aws lambda invoke` with an empty
payload, and prints the result, which holds only counts (months, services,
days) and is also written to `build/costs-fetch.json`. If the fetch fails it
writes nothing, keeps the previous snapshot, logs only the error's name to
`/observatorygrid/api/costs-fetch`, and the step stops with an error. Cost
Explorer must be enabled on the account first (Billing console, once; data
appears up to 24 hours later). Each fetch makes about four Cost Explorer
requests ($0.01 each). `--dry-run` prints the command without invoking
anything; `--review` is refused.

### How sign-in and the encrypted tokens work

- The browser never holds a Cognito token. The auth Lambda signs users in as a
  confidential client: `AdminInitiateAuth` for email/password, and the OAuth
  code exchange (with PKCE and a browser-bound `state`) for social sign-in.
- The Cognito refresh token stays server-side in the auth table, encrypted
  under the data key with an encryption context bound to its session record.
  The browser gets only a random session ID in a `__Host-og_session` cookie
  (`HttpOnly`, `Secure`, `SameSite=Lax`); the table stores its SHA-256.
- For API calls the browser gets a nested JWE: the Cognito access token,
  encrypted with `RSA-OAEP-256` + `A256GCM` under the public half of a KMS RSA
  key. It is held in page memory only and refreshed a minute before its inner
  token's 15-minute expiry.
- The API Gateway Lambda authorizer decrypts the content key with KMS (the
  private key never leaves KMS), then verifies the inner token's signature,
  issuer, client, `token_use`, and expiry with `aws-jwt-verify`. It then
  enforces the route's permissions from `AuthzTable`
  (`docs/design/authorization.md` §4): tokens issued before the user's
  `tokensValidAfter` are rejected, unmapped routes are denied to everyone,
  `/api/admin/*` always requires `admin`, and `admin` also requires MFA
  (`mfaEnabled`, the only profile attribute it may read). Until the
  authorization data is seeded, every protected route, `/api/profile`
  included, is denied. The authorizer result is not cached by default
  (`AuthorizerCacheSeconds=0`). Raising it also requires adding
  `$context.routeKey` to the authorizer's identity sources. A feature-flag or
  route-requirement change takes that cache TTL plus about 10 s (each function
  instance re-checks the configuration version at most every 10 s) to reach a
  signed-in caller.
- State-changing auth routes require an `x-og-request` header and a matching
  `Origin`, on top of `SameSite=Lax`.
- Two-factor authentication is optional TOTP (authenticator apps) for
  email/password accounts; social sign-ins rely on the provider's own MFA.
  Users turn it on from the profile page (QR code, then a confirming code).
  At sign-in, Cognito's MFA challenge session stays in the auth table behind a
  random handle, valid for 5 minutes and 5 code attempts. Turning MFA off
  requires the password and a current code.
- Profiles (names, provider, email-consent history) live in the profile table,
  keyed by Cognito `sub`. Opting in also writes the address to the SES contact
  list's `updates` topic, which defaults to opted out.
- Deleting an account (profile page; password accounts re-enter the password,
  and the code if MFA is on) removes the SES contact, the profile, every
  session (found through the auth table's `by-sub` index), and the Cognito
  user, after a global sign-out. Point-in-time recovery is limited to 30 days
  and logs are kept for 30 days, matching the privacy policy's promise that
  backup copies are gone within 30 days.
- Signing out revokes the refresh token and deletes the session. An
  already-issued JWE remains valid until its inner token expires (at most 15
  minutes); disabling a user takes effect at the next refresh.

### 9. Frame analysis

```sh
python3 infrastructure/deploy.py api                              # first: the exports the analysis stack imports
python3 infrastructure/deploy.py analysis --operator-email ops@example.com
python3 infrastructure/deploy.py analysis-image                   # build and push the image of this commit
python3 infrastructure/deploy.py analysis                         # point the task definitions at it
python3 infrastructure/deploy.py api                              # let ResponsesFunction start executions
```

`analysis` looks up the region's managed prefix lists for S3 and DynamoDB
(`aws ec2 describe-managed-prefix-lists`, read-only; the tasks' security group
allows HTTPS out only to them and to the interface endpoints), then deploys
`analysis.yaml` with `CAPABILITY_IAM`. It passes `ImageTag=<git SHA>` when the
repository holds the image of the checked-out commit (`aws ecr describe-images`)
or the one named by `--image-tag` (which must exist); otherwise the tag keeps its
value (`unset` on the first deploy, when the repository is still empty, so no
task can start yet). `--operator-email` subscribes an address to the operator
topic (`observatorygrid-operator`); SNS emails it a confirmation link. The
alarm `observatorygrid-analysis-failed-executions` notifies the topic when an
execution fails, times out or is aborted.

`analysis-image` refuses while `analysis/` has uncommitted changes, because the
tag is the commit's full SHA and tags are immutable. It reads the stack's
`RepositoryUri`, skips everything if that tag is already pushed, and otherwise
runs `docker build --platform linux/amd64 --tag <uri>:<sha> analysis/`,
`aws ecr get-login-password | docker login --username AWS --password-stdin <registry>`
(the password is never printed) and `docker push <uri>:<sha>`. With `--review`
it builds locally and does not push; `--dry-run` prints the commands.

What the stack holds:

- **Network.** `Vpc` with `PrivateSubnetA` and `PrivateSubnetB` (the first two
  /20s of `VpcCidr`, default `10.80.0.0/16`) and one route table with no route
  besides the local one and the gateway endpoints' (no internet, NAT or
  egress-only gateway). `TaskSecurityGroup` has no inbound rule and allows TCP
  443 out only to the S3 and DynamoDB prefix lists and to
  `EndpointSecurityGroup`, which accepts 443 from the tasks and has no egress.
- **Endpoints.** S3 and DynamoDB gateway endpoints; `ecr.api`, `ecr.dkr` and
  `logs` interface endpoints in `PrivateSubnetA` only, with private DNS. The
  policies allow the task role `<bucket>/responses/*`, `ResponsesTable` and
  `Query` on `RequestsTable` (comparison stars, T-104), the
  execution role the repository, the log group and an ECR auth token, and
  anyone only `GetObject` on the regional ECR layer bucket
  (`prod-<region>-starport-layer-bucket`, which ECR's presigned layer URLs
  point at).
- **Repository** `observatorygrid-analysis`: immutable tags, scan on push,
  KMS encryption (AWS-managed key), lifecycle keeping the last 5 images.
- **ECS.** Cluster `observatorygrid-analysis` with `FARGATE` and `FARGATE_SPOT`;
  task definitions `observatorygrid-analysis-analyze`,
  `observatorygrid-analysis-photometry` and `observatorygrid-analysis-archive`
  (same image, command `analyze`, `photometry` or `archive`; the photometry
  task also gets `REQUESTS_TABLE`; X86_64 because the pinned ASTAP build is amd64, T-079; 2 vCPU,
  8 GB, 50 GiB ephemeral storage; user 10001); logs to `/observatorygrid/analysis`
  (30 days). `ExecutionRole` pulls from the repository and writes the logs;
  `TaskRole` has `GetObject`, `PutObject`, `DeleteObject` and the multipart
  calls on `<bucket>/responses/*`, the observations key through S3 for this
  bucket, `UpdateItem`, `PutItem` and `Query` on `ResponsesTable` in `REQ#`
  partitions, `Query` on `RequestsTable` in `REQ#` partitions (a request's
  `COMP#` comparison stars, `docs/design/photometry.md` §2 decision 3), and the
  data key through DynamoDB.
- **State machine** `observatorygrid-analysis` (standard). The API starts one
  execution per response, named after the response id, with input
  `{"requestId", "responseId"}` (passed to the tasks as `REQUEST_ID` and
  `RESPONSE_ID`). `Analyze` runs on Fargate Spot, is retried once on Spot and
  then once on demand (`AnalyzeOnDemand`), each try limited to 6 hours; if it
  still fails, `MarkAnalysisFailed` sets the response's `status` to
  `analysis-failed` (only from `submitted` or `analyzing`). `Archive` runs
  either way, with the same Spot-then-on-demand pattern; an execution whose
  analysis or archive failed ends failed. A finished analysis first invokes
  the API stack's `AnalysisReadyFunction` (`NotifyReady`: the researcher's
  email, retried twice; a failure goes on too). Then `NeedsPhotometry` runs
  `Photometry` only when the execution's input has `"photometry": true` (the
  API sets it for transit, variable-star and Custom photometry requests;
  `docs/design/photometry.md`), with the same Spot-then-on-demand pattern;
  if it fails, `MarkPhotometryFailed` sets `photometryStatus` to `failed` (only
  from `running`; the response's `status` is untouched) and `Archive` runs as
  always. `StateMachineRole` may
  run the three task families in this cluster, watch and stop their tasks, pass
  the two roles to ECS, use Step Functions' managed ECS event rule, invoke that
  one function, and update `ResponsesTable` items in `REQ#` partitions.
- **Image.** `analysis/Dockerfile` installs Debian's `python3` from the pinned
  snapshot and a venv (`/opt/venv`) with `analysis/requirements.txt` (binary
  wheels only), copies `frame_analysis/`, and puts the task commands `analyze`,
  `photometry` and `archive` on `PATH` (no entrypoint). `analyze` (T-082) reads the
  response's file items, streams each file (a zip entry by entry) to the task's
  disk, writes `ANALYSIS#…` rows to `ResponsesTable` as each finishes (skipping
  files that already have rows, so a retried task resumes), keeps progress on
  the response and ends with the summary and status `analyzed`. `photometry`
  (T-104) measures the light curve of an `analyzed` response whose request
  needs one: `PHOT#…` rows and `photometrySummary` on the response
  (`photometryStatus` running → done/failed/none); it never changes `status`.
  `archive`
  (T-083) streams an `analyzed` or `analysis-failed` response's files into
  `responses/<requestId>/<responseId>/archive.tar` (multipart upload,
  `StorageClass: GLACIER_IR`, 128 MB parts with SHA-256 checksums) with
  `analysis.csv`, `analysis.json`, the photometry files when there are any
  (`photometry.csv`, `photometry.json`, `comparison-stars.csv`), `LICENSE.txt`
  and `manifest.json`, sets
  status `archived` and only then deletes the originals; a zip-mode response's
  zip is copied in place to `GLACIER_IR` with those files beside it. A failure
  aborts the upload and leaves the originals. Retention, moderation removal and
  erasure delete the archive objects by key. The task role's existing
  `s3:GetObject`/`PutObject`/`DeleteObject`/`AbortMultipartUpload` on
  `responses/*` cover this (multipart and copy are `PutObject`).

**The one `*` resource (approved exception, CLAUDE.md rule 3):** pulling from
a private ECR repository needs `ecr:GetAuthorizationToken`, which has no
resource-level permissions. `ExecutionRole` and the `ecr.api` endpoint policy
(principal `ExecutionRole`) each have an `EcrAuthToken` statement granting only
that action on `*`, with a comment citing `docs/design/frame-analysis.md` §6.
The token grants nothing beyond the role's repository-scoped pull permissions.

With `analysis --review` (or `--dry-run`) the step prints what to check in the
change set:

- no `AWS::EC2::InternetGateway`, `NatGateway`, `EgressOnlyInternetGateway` or
  `Route` resource; the route table holds only the local and gateway-endpoint
  routes;
- `TaskSecurityGroup` has no inbound rule; outbound only TCP 443 to the two
  prefix lists and `EndpointSecurityGroup`;
- the three interface endpoints are in `PrivateSubnetA` only, with private DNS;
  every endpoint policy names only the resources above;
- the repository has immutable tags, scan on push and keeps 5 images;
- the three roles have no `*` action or resource, except the approved
  exception: `EcrAuthToken` (`ecr:GetAuthorizationToken` on `*`) on
  `ExecutionRole` and in the `ecr.api` endpoint policy (principal
  `ExecutionRole`), `docs/design/frame-analysis.md` §6; `TaskRole` reaches S3
  only on `<bucket>/responses/*`, `ResponsesTable` only in `REQ#` partitions
  and `RequestsTable` only by `Query` in `REQ#` partitions (`ComparisonStars`,
  T-104; also in the DynamoDB endpoint policy);
- the task definitions (analyze, photometry, archive) are X86_64, 2 vCPU, 8 GB,
  50 GiB, with the image tag you pushed (`:unset` before the first push);
- the state machine's Spot/on-demand retries, 6-hour timeouts and failure path;
  `NotifyReady` invokes only the analysis-ready function and always goes on;
  `Photometry` runs only for `"photometry": true` and always goes on to
  `Archive` (`MarkPhotometryFailed` touches only `photometryStatus`);
- the alarm notifies `OperatorTopic`; confirm the email subscription.

## Design notes

- Every IAM statement limited by `ForAllValues:StringEquals` on
  `dynamodb:Attributes` (the authorizer's MFA-status read, the erasure and
  authorization writes) also has `Null: {dynamodb:Attributes: 'false'}`.
  `ForAllValues` is true when the key is absent, so without the `Null` condition
  a request naming no attributes (a `GetItem` with no projection) could match.
  The authorizer always sends a `ProjectionExpression`.
- The bucket is never public. CloudFront reads it through Origin Access Control,
  granted by a bucket policy scoped to this distribution. The policy also denies
  any non-TLS request.
- S3 uses a customer-managed KMS key (`alias/observatorygrid-site`) with
  automatic rotation and S3 Bucket Keys. The key policy grants decrypt only to
  this distribution and enables account IAM permissions for administrators and
  uploaders. Upload identities need `kms:GenerateDataKey` (and `kms:Decrypt` for
  multipart uploads) in addition to S3 permissions.
- The bucket and key have `DeletionPolicy: Retain`, so deleting the stack
  leaves them in place.
- The CloudFront origin domain is built from the bucket's deterministic name
  rather than a reference to the bucket. The key policy references the
  distribution and the bucket references the key, so a direct reference would
  be circular.
- The viewer-request function serves `index.html` for paths without a file
  extension (outside `/api/`), replacing distribution-wide custom error
  responses that would also have rewritten API errors into 200s. It also
  redirects `www` to the apex so the host-only session cookie has one home.
- The observations bucket's name is built from the account and region rather
  than referenced: the bucket depends on the inspect function (its event
  notification), so the roles, the key policy and the function's invoke
  permission (`SourceArn`) name it instead. The bucket waits for that
  permission (`DependsOn`), which S3 checks when it saves the notification.
- The API's default `execute-api` endpoint stays enabled (CloudFront uses it as
  its origin), but every function behind the HTTP API refuses requests without
  CloudFront's origin header, so the per-IP limits can trust `X-Forwarded-For`
  (`docs/design/authorization.md` §13; "Origin secret" under step 5).
- Access logging, WAF, and paid Shield Advanced are not configured. The API's
  sign-up, sign-in, and email-sending routes have tighter stage throttling.

## Migrating from Terraform

The live site was originally deployed with Terraform, whose local state is in
`infrastructure/terraform.tfstate` (ignored by Git). The CloudFormation stacks
create resources with the same names (bucket, KMS alias, OAC, CloudFront
aliases, DNS records, certificate validation records), so the Terraform
resources must be destroyed first. Expect the site to be unavailable from the
destroy until the hosting stack finishes deploying, typically 15–30 minutes.

1. Check out the last Terraform revision (`ce75fbc`, the parent of the commit
   that removed Terraform) alongside this one and copy the state into it. Use
   the commit rather than a branch name: a local `main` that hasn't been pulled
   may predate the Terraform configuration.

   ```sh
   git worktree add --detach ../observatorygrid-terraform b9fa1f4^
   cp infrastructure/terraform.tfstate ../observatorygrid-terraform/infrastructure/
   terraform -chdir=../observatorygrid-terraform/infrastructure init
   ```

2. Empty the bucket, including all object versions and delete markers. The
   Terraform bucket has no `force_destroy`, so destroy fails on a non-empty
   bucket. Use the S3 console's **Empty** action, or delete versions with the CLI.

3. Run `terraform -chdir=../observatorygrid-terraform/infrastructure destroy`
   and review the plan before confirming. The old KMS key enters its 30-day
   pending-deletion window; its alias is released immediately.

4. Deploy and publish with `python3 infrastructure/deploy.py foundation`.

5. Remove the worktree (`git worktree remove ../observatorygrid-terraform`) and
   delete `infrastructure/terraform.tfstate` and `infrastructure/.terraform/`.
