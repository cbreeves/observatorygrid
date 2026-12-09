---
id: T-024
title: Deploy researcher applications and check (human)
milestone: M3 Researchers
status: todo
depends: [T-009, T-019, T-021, T-022, T-023]
size: S
human_input: required
---
# T-024: Deploy researcher applications and check (human)

## Goal
Researcher applications are live, and every path works as designed.

## Scope
1. Review, then deploy:
   ```bash
   python3 infrastructure/deploy.py api --review
   python3 infrastructure/deploy.py api
   python3 infrastructure/deploy.py authz-bootstrap --admin-email <your email>   # researcher role and permissions
   python3 infrastructure/deploy.py hosting site
   ```
2. Check, with a second (non-admin) test account as the applicant:
   - [ ] The notice and the policy row are live, with no draft banner.
   - [ ] The application can't be submitted without accepting the notice. It is submitted with the notice version recorded (visible in the review detail).
   - [ ] Your own application, if you make one, shows no decision buttons.
   - [ ] Reject with "may edit and resubmit" and a message: the applicant gets the email, sees the message, edits and resubmits, and the review shows what changed.
   - [ ] Reject with "after N days": the applicant sees the date and can't submit before it.
   - [ ] Reject with "banned", then withdraw-and-reapply is refused. Lift the ban: the applicant can apply.
   - [ ] Approve: the applicant's next action succeeds without a reload, `/researcher` shows approved, and the Users tab shows the `researcher` role.
   - [ ] The Audit tab shows every decision.
   - [ ] Deleting the test account removes its applications.
3. Record the results below, then `tools/tickets/tickets.py set T-024 done`.

## Acceptance criteria
- [ ] All checks above pass.

## Follow-ups
-

## Progress log
