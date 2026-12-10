# SPDX-License-Identifier: Apache-2.0
# Frame-analysis container image (docs/design/frame-analysis.md §5, §6; T-079).
#
# GPL/LGPL programs and their data are installed here ONLY under the CLAUDE.md rule 1 exception: as
# separate executables our code runs as subprocesses, fetched at build time with pinned versions and
# checksums, never committed, never imported or linked, and the image is never distributed outside
# the AWS account. Versions, sources, checksums, licenses and credits: analysis/THIRD-PARTY.md.
#
# Build (local):  docker build -t observatorygrid-analysis:local analysis/
#   without the D50 star database (see below):  --build-arg WITH_D50=0
# Architecture: linux/amd64 (THIRD-PARTY.md "Architecture"); the ASTAP pins below are amd64 builds.
#
# Base: Debian unstable ("sid") slim, pinned by digest, with apt reading only a fixed
# snapshot.debian.org date, so every Debian package version is frozen (apt still checks the
# archive's signatures). Why unstable: Siril 1.4.5 there is built with libXISF and its siril-cli runs
# headless; trixie's Siril 1.2.6 has no XISF reader and its siril-cli exits with "cannot open
# display"; forky's Siril 1.4.2 crashes (SIGSEGV) loading XISF (T-079 progress log). Updating means
# moving DEBIAN_SNAPSHOT and the version pins together, then rerunning analysis/test/smoke.sh.
ARG BASE_IMAGE=debian:sid-slim@sha256:221cb1673dc474811ff69c5d40750ad1c7043b45df553072709a58328b6a156e
ARG DEBIAN_SNAPSHOT=20261208T000000Z

# ---------------------------------------------------------------------------------------------------
# Stage 1: download and verify ASTAP's command-line solver and the D50 star database. curl and unzip
# stay in this stage; only the verified, unpacked files are copied into the final image.
#
# WITH_D50 defaults to 1. The D50 database is an extract of Gaia DR3 (CC BY-NC 3.0 IGO), admitted by
# the human's decision of 2026-12-09 (CLAUDE.md rule 1, docs/design/frame-analysis.md §5) for
# non-commercial use only: ESA's written authorisation must be recorded in analysis/THIRD-PARTY.md
# before ObservatoryGrid charges for anything. WITH_D50=0 builds an image whose astap_cli cannot solve.
FROM ${BASE_IMAGE} AS fetch
ARG DEBIAN_SNAPSHOT
ARG WITH_D50=1

# ASTAP command-line solver, amd64, file "v2025.07.16" (reports "CLI-2025.07.14"), from the project's
# official SourceForge downloads ("older/" holds the versioned files, which don't change).
ARG ASTAP_CLI_URL="https://downloads.sourceforge.net/project/astap-program/linux_installer/older/astap_command-line_version_Linux_amd64%20v2025.07.16.zip"
ARG ASTAP_CLI_SHA256=9427d610de7bcb2912ea8a50d5dcab2a45c3795bc375276a20547d24fc0adcae
# D50 star database (Gaia DR3 extract, 5000 stars/deg², fields 0.2°–6°), file dated 2023-12-04.
# HyperLEDA files are NOT installed (non-commercial terms).
ARG D50_URL="https://downloads.sourceforge.net/project/astap-program/star_databases/d50_star_database.zip"
ARG D50_SHA256=ca89a958ca0808185f0e546541b4ac73addc40fee4ad8bdd8bb79981c1dd8b43

RUN rm -f /etc/apt/sources.list.d/* \
 && echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} unstable main" \
      > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /fetch
RUN curl -fsSL --retry 3 -o astap_cli.zip "$ASTAP_CLI_URL" \
 && echo "$ASTAP_CLI_SHA256  astap_cli.zip" | sha256sum -c - \
 && mkdir -p /opt/astap \
 && unzip -q astap_cli.zip -d /opt/astap \
 && chmod 0755 /opt/astap/astap_cli \
 && rm -f astap_cli.zip
RUN if [ "$WITH_D50" = 1 ]; then \
      curl -fsSL --retry 3 -o d50.zip "$D50_URL" \
      && echo "$D50_SHA256  d50.zip" | sha256sum -c - \
      && unzip -q d50.zip -d /opt/astap \
      && chmod 0644 /opt/astap/*.1476 \
      && test "$(ls /opt/astap/d50_*.1476 | wc -l)" = 1476 \
      && rm -f d50.zip; \
    fi

# ---------------------------------------------------------------------------------------------------
# Stage 2: the analysis image.
FROM ${BASE_IMAGE}
ARG DEBIAN_SNAPSHOT

# siril provides siril-cli (XISF through libXISF, DSLR raw through LibRaw); ffmpeg decodes AVI. Both
# run only as subprocesses. Exact versions, as found in the snapshot above.
ARG SIRIL_VERSION=1.4.5+ds-1+b1
ARG SIRIL_COMMON_VERSION=1.4.5+ds-1
ARG LIBXISF_VERSION=0.2.15-1
ARG LIBRAW_VERSION=0.22.3-2
ARG FFMPEG_VERSION=7:9.1-3
RUN rm -f /etc/apt/sources.list.d/* \
 && echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} unstable main" \
      > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      "siril=${SIRIL_VERSION}" "siril-common=${SIRIL_COMMON_VERSION}" "libxisf0=${LIBXISF_VERSION}" \
      "libraw25=${LIBRAW_VERSION}" "ffmpeg=${FFMPEG_VERSION}" \
 && rm -rf /var/lib/apt/lists/*

COPY --from=fetch /opt/astap /opt/astap
RUN ln -s /opt/astap/astap_cli /usr/local/bin/astap_cli

# Python for the analysis package (T-082): Debian's python3 (PSF license) from the same snapshot, and a venv with
# analysis/requirements.txt (pinned, license-checked by tools/ci.sh), binary wheels only: the image has no compilers.
ARG PYTHON_VERSION=3.14.8-1
RUN apt-get update \
 && apt-get install -y --no-install-recommends "python3=${PYTHON_VERSION}" "python3-venv=${PYTHON_VERSION}" \
 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/frame-analysis/requirements.txt
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir --disable-pip-version-check --only-binary :all: \
      -r /opt/frame-analysis/requirements.txt
COPY frame_analysis /opt/frame-analysis/frame_analysis
# The task definitions' commands (infrastructure/analysis.yaml: `analyze`, `photometry`, `archive`) are programs on PATH, so
# the image needs no entrypoint and the smoke test still runs astap_cli, siril-cli and ffmpeg directly.
RUN echo /opt/frame-analysis > "$(/opt/venv/bin/python -I -c 'import site; print(site.getsitepackages()[0])')/frame-analysis.pth" \
 && for cmd in analyze photometry archive; do \
      printf '#!/bin/sh\nexec /opt/venv/bin/python -I -B -m frame_analysis.task %s "$@"\n' "$cmd" > "/usr/local/bin/$cmd"; \
      chmod 0755 "/usr/local/bin/$cmd"; \
    done \
 && /opt/venv/bin/python -I -B -m frame_analysis.task check

# Unprivileged user; HOME is where siril-cli keeps its settings. The analysis works in /work.
RUN useradd --create-home --uid 10001 --user-group analysis \
 && mkdir -p /work && chown analysis:analysis /work
USER analysis
ENV HOME=/home/analysis
WORKDIR /work

# Batch tasks, not a service: the health of a run is its exit code.
HEALTHCHECK NONE
