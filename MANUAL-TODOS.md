# Manual to-dos (started 2026-12-09)

Things only you can do or decide. Delete lines as you finish them. Coding follow-ups belong in the tickets' `## Follow-ups` sections.

## Before the first ticket run
- [T-000] Install Node.js 24+ and get `tools/ci.sh` to pass.
- Review `CLAUDE.md` (rules and ticket protocol), then commit the ticket tooling: the runner needs ticket files committed before it can create worktrees for them.
- Write the plan the tickets come from (product goals, milestones), or ask Claude to draft one and split it into `tickets/T-XXX-*.md` files from `tickets/TEMPLATE.md`, adding each to the dependency graph in `tickets/README.md`.

## Deployments
- Tickets never deploy (CLAUDE.md rule 2). When a ticket changes `infrastructure/` or `api/`, its log says which `python3 infrastructure/deploy.py ...` steps you need to run; consider `--review` first.
- Request SES production access in `us-east-2` before opening registration: until then email/password sign-ups get no verification code (`infrastructure/README.md`, Application stacks → 1. Email).
