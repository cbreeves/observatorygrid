# Researcher applications

Status: **reviewed** (2026-12-09; decisions in §11). Builds on `authorization.md` (roles, permissions, `tokensValidAfter`, the admin UI, account erasure) and `usage-counting.md` (feature events).

## 1. Goal

Any signed-in user can apply to become a **researcher**. The form asks about their institution, their role, and their near- and long-term research goals, and the applicant must accept the **Researcher Privacy Notice** to submit. Reviewers approve or reject. A rejection can carry a message to the applicant and sets whether and how they may try again. Approval adds the user to the `researcher` role, and the change reaches them on their next request without a reload or sign-in.

This is a light check that someone is who they say they are and wants telescope time for research. It is not a grant proposal, and the form should take about five minutes. Reviewers make one decision per submission; there is no back-and-forth.

## 2. The form

Prefilled and read-only: name and account email (from the profile). The applicant changes them on their profile, not here.

Fields marked **👁 shown to observers** are shown, once the applicant is approved, to an observer viewing a request this researcher published that the observer was matched to (by equipment profile), for example in a pop-up on that request (§9.1). There is no directory or search of researchers. The form marks these fields, and the notice lists them.

### About your institution
| Field | Type | Required | Shown to observers |
| --- | --- | --- | --- |
| Institution or organisation | text, ≤ 150 | yes | 👁 |
| Kind | one of: university · research institute · observatory · government or space agency · company · school or college · independent researcher (no institution) · other | yes | 👁 |
| Country | ISO country list | yes | 👁 |
| Department, group or project | text, ≤ 150 | no | 👁 |
| Institution website | `https://` URL | no | 👁 |

If the kind is "independent researcher", the institution name becomes optional and the label reads "Affiliation, if any".

### About you
| Field | Type | Required | Shown to observers |
| --- | --- | --- | --- |
| Position | one of: faculty / principal investigator · postdoctoral researcher · PhD student · master's student · undergraduate · research staff or engineer · educator · amateur or citizen scientist · other | yes | 👁 |
| Title (as you'd like it shown) | text, ≤ 100 | no | 👁 |
| ORCID iD | `0000-0000-0000-000X`, checksum validated | no (recommended) | 👁 |
| Supervisor or PI | name only, ≤ 100, shown for students | no | reviewers only |
| Links to your work | up to 3 `https://` URLs: publications (ADS, arXiv), a lab or personal page, AAVSO / MPC / BAA observer page | no | 👁 |

Only a supervisor's **name** is asked for, never their email, because we have no basis to collect a third party's contact details. It is shown only to reviewers.

### Your research
| Field | Type | Required | Shown to observers |
| --- | --- | --- | --- |
| Research areas | multi-select: exoplanets and transits · variable stars · asteroids, comets and NEOs · occultations · transients and supernovae · galaxies and AGN · star clusters and nebulae · solar system · astrometry · spectroscopy · education and outreach · other | yes, ≥ 1 | 👁 |
| Near-term goals: what would you like to observe in the next 6–12 months, and why? | text, 100–1,500 | yes | 👁 |
| Long-term goals: where is this work heading? | text, ≤ 1,500 | yes | 👁 |
| Kinds of observations you expect to request | multi-select: imaging · time-series photometry · spectroscopy · astrometry · rapid follow-up of alerts · long-baseline monitoring · not sure yet | no | 👁 |
| Anything else reviewers should know | text, ≤ 1,000 | no | reviewers only |

### Accept and submit
- [ ] "I have read and accept the **Researcher Privacy Notice**" (a link to `/privacy/researchers`, which opens in a new tab). Required. The notice's version is shown next to the box.
- [ ] "The information above is accurate, and I'm applying on my own behalf." Required.

Character counts are shown on the long fields. A draft is kept in the page's memory only. Nothing is saved until the applicant submits, and nothing is written to browser storage. Institutional emails are not verified; reviewers check identity manually from ORCID, links and the institution (§11 decision 5).

## 3. Lifecycle

```
 (none) ──submit──► pending ──approve──► approved
                      │
                      └──reject──► rejected, with one resubmission option:
                                     • edit       ──edit & resubmit──► pending (same application, new version)
                                     • new after N days ──(after N days) submit new──► pending (new application)
                                     • banned     (no further applications)
 pending ──withdraw (applicant)──► withdrawn ──submit new──► pending
```

- A user has **at most one open (pending) application.** Earlier ones are kept as history while the account exists.
- **Reject** has three parts:
  - **Resubmission option:** the reviewer chooses exactly one.
    - **"may edit and resubmit":** the applicant edits the same application, and resubmitting makes it pending again with a new version. History keeps every version and decision.
    - **"may submit a new application after N days":** the reviewer picks N (default 30, range 1–365), and the page tells the applicant the date.
    - **"banned from resubmission":** the applicant can't apply again.
  - **Message to the applicant:** optional. The "issues identified", shown on their `/researcher` page and in the decision email. With no message, the applicant sees only that the application was not approved and what they may do next.
  - **Internal note:** optional, never shown to the applicant.
- **Changing resubmission terms later:** a reviewer can change a rejected application's option, for example to lift a ban or shorten the wait. This is audited like a decision.
- **Approved:** the user joins the Cognito group `researcher`, and `tokensValidAfter` is set so the change reaches them invisibly (`authorization.md` §4.1). Losing researcher status later is a role change in the Users tab, which the audit log records.
- **No one reviews their own application.** The API refuses it, even for an admin.

## 4. Permissions and roles

| Name | What | Seeded by bootstrap |
| --- | --- | --- |
| role `researcher` | Cognito group that approval adds users to | created |
| permission `researcher` | held by the role. Future researcher features require this, or finer permissions granted to the role later | created, granted to `researcher` |
| permission `researchers:review` | see the queue, decide applications, change resubmission terms | created, granted to `admin` |

Reviewing has its own permission, so you can give it to someone without full admin rights. The admin UI shows the Researchers tab to anyone holding it.

## 5. API

Applicant (all `authenticated`, in the route map and in code):

| Route | Purpose |
| --- | --- |
| `GET /api/researcher/application` | my current application, status, any message to me, what I may do next (`canSubmitNew`, `canEdit`, `canSubmitAfter`), and my history |
| `POST /api/researcher/application` | submit a new application. Refused while one is pending, before a rejection's waiting period ends, when banned, or when already a researcher |
| `PUT /api/researcher/application` | edit and resubmit, only when the last rejection allows editing |
| `POST /api/researcher/application/withdraw` | withdraw a pending application |

Every submit and resubmit must carry `noticeVersion`, the Researcher Privacy Notice version the applicant accepted. A version that isn't current is refused (409, "the notice has changed, please review it"). The version and acceptance time are stored with that version of the application.

Reviewers (`researchers:review`):

| Route | Purpose |
| --- | --- |
| `GET /api/researcher-applications?status=&cursor=` | queue: pending first, oldest first, paginated |
| `GET /api/researcher-applications/{id}` | one application with its versions and decisions, the applicant's earlier applications, and account facts: account age, email verified, MFA on, sign-in method |
| `POST /api/researcher-applications/{id}/decision` | `{ decision: 'approve' }` or `{ decision: 'reject', resubmission: 'edit' \| 'after_days' \| 'banned', days?, message?, note? }` |
| `POST /api/researcher-applications/{id}/email-preview` | the email a drafted decision would send (body as for `decision`; `version` and `note` not needed): `{ subject, text }`, rendered by the API's email template; no side effects (T-051) |
| `PUT /api/researcher-applications/{id}/resubmission` | change a rejected application's resubmission option (`{ resubmission, days?, note? }`) |

Rules:
- **Validation** is shared: the same rules in the API and the form.
- **Throttles:** tight on submit and resubmit.
- **Decisions are conditional writes** on the application's current status and version, so two reviewers can't both decide it, and a decision can't land on a version the reviewer didn't see.
- **Approval** is one sequence: Cognito `AdminAddUserToGroup` and `tokensValidAfter`, then the decision and audit entry through `writeWithAudit`. If the Cognito call fails, nothing is recorded and the reviewer sees the error.
- **A ban** is enforced from the user's latest rejected application, so withdrawing can't get around it.
- **Audit and usage:** every decision and resubmission change is audited. Usage events (`usage-counting.md`): `researcher.applied`, `researcher.resubmitted`, `researcher.approved`, `researcher.rejected`.

**Functions.** A new `ResearcherFunction` serves both sets of routes; the middleware applies each route's permission. Its role:
- read and write on `ApplicationsTable`;
- `AdminAddUserToGroup`, `AdminGetUser` and `AdminListGroupsForUser` on the user pool;
- `UpdateItem` on `AuthzTable` `USER#` items;
- `GetItem` on `ProfileTable`;
- SES send (§7);
- the usage counter.

## 6. Data: new `ApplicationsTable`

Applications get their own table, not the profile table: the profile function lets users edit their own record, and an application's status must never be user-editable.

| pk | sk | Attributes |
| --- | --- | --- |
| `USER#<sub>` | `APP#<submittedAt>#<id>` | status, current form fields, version, `noticeVersion`, `noticeAcceptedAt`, resubmission option (`edit` / `after` date / `banned`), `statusKey`, timestamps |
| `USER#<sub>` | `APP#…#V#<n>` | an earlier version of the form, with its `noticeVersion` and acceptance time |
| `USER#<sub>` | `APP#…#D#<at>` | a decision or resubmission change: reviewer `sub`, decision, option, message to the applicant, internal note |

GSI `queue` on `statusKey` and `submittedAt` for the reviewers' list; `id` lookups via a second small GSI. Encrypted with the data key, PITR, retained.

- **Erasure:** account deletion deletes all of the user's `USER#<sub>` items. This is a new eraser in `eraseUser` (`authorization.md` §5.1). Decisions a deleted *reviewer* made stay on the applicant's record, with the reviewer pseudonymized like audit entries: their `reviewerSub` becomes the same `deleted-user-<id>` as their audit entries. The eraser finds the decisions without a scan from the reviewer's audit entries (`audit-by-actor`; every decision is audited with target `APPLICATION#<id>`), then the `by-id` index and a `Query` of the applicant's `…#D#` items, and rewrites `reviewerSub` with a conditional PartiQL `UPDATE`. The auth function may change only `reviewerSub`, and only on existing items (`authorization.md` §5, §5.1).
- **Retention:** kept while the account exists, as the privacy notices say.

## 7. Email

Applicants get a short email when their application is decided:
- **approved:** a link to `/researcher`;
- **rejected:** the reviewer's message if there is one, what they may do next (edit and resubmit; apply again from a date; or no further applications), and a link to `/researcher`.

These are account emails, which the privacy policy already covers ("sent whenever you need them"). They go through SES with the existing domain identity and configuration set, plain text only. Reviewers are not emailed; the admin header shows the pending count to anyone with `researchers:review` (§11 decision 3).

## 8. Site

- **`/researcher`** (signed in): a short explanation of what researcher status is for, then by state:
  - no application: the form;
  - pending: "Submitted on …; we'll email you", a read-only copy, and **Withdraw**;
  - approved: "You're an approved researcher", with a preview of exactly what an observer sees in a request pop-up (§9.1);
  - rejected, editable: the reviewer's message if any, then the form prefilled, and **Resubmit**;
  - rejected, after a date: the message if any, and when they can apply again;
  - rejected, banned: the message if any, and "You can't submit further applications";
  - withdrawn: the form.
- **Profile page:** a "Researcher status" line linking to `/researcher`.
- **Admin UI, Researchers tab** (`researchers:review`):
  - a queue with filters by status, oldest pending first, showing name, institution, position and waiting time;
  - a detail view with every answer, ORCID and links as links (new tab, `rel="noopener noreferrer"`), account facts, version history with what changed since the last rejection, the notice version accepted, and earlier applications;
  - **Approve**, or **Reject** with the resubmission option (edit / after N days / banned), an optional message to the applicant (with a preview of the email), and an optional internal note, behind a confirmation dialog;
  - on a rejected application, **Change resubmission terms**;
  - your own application shows no decision buttons.

## 9. Researcher Privacy Notice (new) and the general policy

Approved researchers' details are shown to observers, which the general Privacy Policy does not cover. A separate **Researcher Privacy Notice**, at `/privacy/researchers`, covers it. Applicants must accept it to submit (§2).

**What it says** (drafted in T-020, wording approved by you in T-023):
1. **Who it applies to:** people who apply for, or hold, researcher status. It adds to the general Privacy Policy and does not replace it.
2. **What we collect:** the application fields (§2), the notice version accepted and when, review decisions and any messages.
3. **Who sees what:**
   - **reviewers** (ObservatoryGrid staff with review rights) see the whole application, including the reviewers-only fields and history;
   - **observers** see the 👁 fields only while viewing a request of yours that **they** were matched to (researchers publish requests; the platform matches them to observers by equipment profile; researchers do not choose or contact observers directly), for example in a pop-up on that request. Observers are signed-in ObservatoryGrid users who offer telescope time. There is no directory or search of researchers. Your details are never listed, never public, and never shown to signed-out visitors or search engines;
   - your account email is not shown to observers.
4. **Why:** to decide whether to approve you, to let observers decide whether to share their telescope time with you, and to keep a record of decisions.
5. **How long:** while your account exists. Deleting your account deletes your applications and removes your details from observers' view immediately; backups age out within 30 days, as in the general policy.
6. **Stopping:** you can stop being shown to observers at any time by giving up researcher status (by email to the privacy contact until a button exists), or by deleting your account.
7. **Changes:** a new version of the notice is announced, and researchers must accept it to keep researcher status active. Applications always record which version was accepted.
8. **Your rights and contact:** as in the general policy.

### 9.1 Access rule for observers (binding on future request features)
The marketplace's request features are not designed yet. Whatever they become, researcher details reach observers only through this rule:
- **Only through a request.** The details are served by an endpoint keyed by a **request**, never by a researcher (for example `GET /api/requests/{id}/researcher`). It returns them only to an observer the request is **matched** to, and only while they can act on it or see it in their history. Researchers publish requests and the platform matches them to observers by equipment profile; there is no researcher-to-observer addressing.
- **No listing or searching.** There is no endpoint that lists, searches or pages through researchers or their details, and no UI that does.
- **Fixed fields.** It returns only the 👁 fields of the researcher's approved application, never the reviewers-only fields, the account email, or review history.
- **Not cached outside the request view.** The site shows the details in a pop-up on the request and keeps nothing in browser storage.
- **Tested.** These are authorization rules, so their tests must show that another observer, another researcher and a signed-out visitor all get 403/404.

The design of the request features must reference this section, and their tickets must test it.

**Versioning:** the notice's text lives in the site with a version id and effective date (`site/src/legal/researcherNotice.ts`). The API knows the current version id (an environment value set at deploy) and refuses submissions that accepted an older one. When the notice changes, applicants and approved researchers see it again. For approved researchers, enforcing re-acceptance belongs to the marketplace features that use researcher status. Until those exist, `/researcher` shows a banner asking them to accept the new version, and records it.

**The general Privacy Policy** gets one row in "What we collect":

> **Researcher application**, if you apply to become a researcher. Covered by the [Researcher Privacy Notice](/privacy/researchers), which explains what is collected and who can see it.

Its effective date is bumped.

## 10. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-017 | Applications table, validation and applicant API (submit, edit-resubmit, withdraw, notice version); eraser; bootstrap seeds | T-002, T-003, T-004, T-010 | opus |
| T-018 | Review API: queue, detail, approve, reject with resubmission option and message, change resubmission terms, self-review refused, audit | T-017, T-006 | opus |
| T-019 | Decision emails (SES) | T-018 | sonnet |
| T-020 | Researcher Privacy Notice page (versioned, marked draft) and the general policy row | T-000 | sonnet |
| T-021 | Site: `/researcher` page and form (notice acceptance, 👁 markers, all states), profile link | T-017, T-007, T-020 | sonnet |
| T-022 | Admin UI Researchers tab, with the pending count in the header | T-018, T-008 | sonnet |
| T-023 | Approve the Researcher Privacy Notice and the general policy row (human) | T-020 | — |
| T-024 | Deploy researcher applications and check (human) | T-009, T-019, T-021, T-022, T-023 | — |

## 11. Decisions (2026-12-09)

1. **No "request changes" step.** Reviewers only approve or reject. A rejection can carry an optional message to the applicant with the issues identified, and can allow them to edit the same application and resubmit. This keeps applications from going back and forth with reviewers.
2. **On rejection the reviewer chooses** one of: may edit and resubmit; may submit a new application after N days; banned from resubmission. Reviewers can change this later (audited).
3. **Reviewers are not emailed** about new applications; the admin header shows the pending count. The reviewer's optional message is how they respond to the applicant (shown on `/researcher` and in the decision email).
4. **Approved researchers' details are shown to observers.** A separate Researcher Privacy Notice covers this; applicants must accept it to apply, and the accepted version is recorded.
6. **No directory of researchers.** Observers see a researcher's 👁 fields only when viewing a request that researcher published and they were matched to, for example in a pop-up (§9.1). The 👁 field list in §2 is confirmed.
5. **No institutional email verification;** reviewers check identity manually.
7. **Requests are published, not sent** (2026-12-09, T-023 review). Researchers publish requests; the platform matches them to observers by equipment profile. Only matched observers see the researcher's 👁 fields. The notice, `/researcher` and §9.1 say so.
