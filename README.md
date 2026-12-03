# observatorygrid
Monorepo for observatorgrid.space, an online marketplace for amateur astronomers to share their scope time with researchers.

## Layout

- `site/` — the public website: a React app built with Vite. Blog posts are HTML
  fragments in `site/src/posts/`, registered in `site/src/posts/index.ts`.
  Run `npm --prefix site run dev` to work on it locally.
- `infrastructure/` — CloudFormation templates for AWS hosting. See
  [infrastructure/README.md](infrastructure/README.md) for deployment.
