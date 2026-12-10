# SPDX-License-Identifier: Apache-2.0
"""Frame analysis of submitted responses (docs/design/frame-analysis.md §3).

readers    file → images: FITS, .fz, multi-extension FITS and cubes; dispatch to the other formats
convert    siril-cli (XISF, DSLR raw → temporary FITS) and ffprobe/ffmpeg (AVI → raw frames), as subprocesses
ser, adv   our own SER and ADV v2 video readers
color      CFA and RGB: detection, superpixel or green-plane measurement, per-channel statistics
stack      master calibration frames and stacked lights
stats      per-type statistics and the shared star measurement
detect     frame type from names, statistics, IMAGETYP hint
hints      header values, as hints only
astap      the astap_cli wrapper (hints, subprocess, result parsing, failure reasons)
zipstream  zip entries through S3 ranged reads, with the T-070 limits
analyze    rows of the results table
summary    the response's summary
writers    analysis.json and analysis.csv
schema     the shared results schema (analysis.schema.json, from shared/responses/analysis.ts)
"""
