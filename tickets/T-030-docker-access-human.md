---
id: T-030
title: Docker access for your user (human)
milestone: M5 Local infrastructure
status: done
depends: []
size: S
human_input: required
---
# T-030: Docker access for your user (human)

## Goal
Your user (and the ticket sessions started by you) can use Docker without sudo, which SAM CLI and the local emulators need.

## Background
Design: `docs/design/local-infra.md` §8. Found 2026-12-09: `docker` is installed, but `docker info` gives "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock", and your user isn't in the `docker` group.

## Scope
1. `sudo usermod -aG docker "$USER"`, then log out and back in (or reboot). `newgrp docker` only affects one shell.
2. Check: `docker run --rm hello-world`.
3. Restart the ticket scheduler from a new login, so its sessions have the group: `tools/tickets/tickets.py parallel -j 4 --max 99 --bg` (if one is running from before, it keeps running without the group; let it finish first, or stop it).
4. `tools/tickets/tickets.py set T-030 done`.

Being in the `docker` group is equivalent to root on this machine. That's the usual trade-off for local Docker. Rootless Docker is the alternative if you'd rather not, and needs only the same `DOCKER_HOST` everywhere.

## Acceptance criteria
- [ ] `docker run --rm hello-world` works without sudo, from a fresh login.

## Follow-ups
-

## Progress log
