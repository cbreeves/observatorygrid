# observatorygrid
Monorepo for observatorgrid.space, an online marketplace for amateur astronomers to share their scope time with researchers.

## Layout

- `site/` — the public website: a React app built with Vite. Blog posts are HTML
  fragments in `site/src/posts/`, registered in `site/src/posts/index.ts`.
  Run `npm --prefix site run dev` to work on it locally.
- `api/` — TypeScript Lambda handlers for registration, sign-in, the JWE
  authorizer, and profiles. `npm --prefix api test` runs the JWE tests;
  `npm --prefix api run build` bundles them for deployment.
- `infrastructure/` — CloudFormation templates for AWS hosting, email,
  identity, and the API. See
  [infrastructure/README.md](infrastructure/README.md) for deployment.
- `local-infra/` — the whole stack on one machine with emulators (no AWS):
  see [local-infra/README.md](local-infra/README.md).
- `tickets/` — work is planned and delivered as tickets; see
  [tickets/README.md](tickets/README.md) and the rules in [CLAUDE.md](CLAUDE.md).
- `tools/` — `ci.sh` (the gate every change passes), `check.sh` (quick
  check of changed areas), and `tickets/` (the ticket runner and board).
