# SPDX-License-Identifier: Apache-2.0
"""Synthetic time series for the photometry tests (T-104): a field of stars with known magnitudes around a target
whose brightness follows a known curve (a transit of known depth and timing, or a variable star), rendered frame by
frame with drift, seeing changes, sky and shot noise, through a known TAN WCS. Nothing here is a real observation
(CLAUDE.md rule 7): every star is made up."""
from __future__ import annotations

import math
from math import erf, sqrt
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import numpy as np

from . import starfield

#: Magnitude whose star gives this many ADU per frame (integrated, before noise).
ZERO_POINT_MAG = 20.0
ZERO_POINT_ADU = 100.0


def adu(mag: float) -> float:
    return ZERO_POINT_ADU * 10 ** (-0.4 * (mag - ZERO_POINT_MAG))


@dataclass
class Scene:
    field: starfield.Field
    #: (n, 3): ra, dec, mag; row 0 is the target (its mag is the out-of-transit / mean magnitude).
    stars: np.ndarray
    gain: float = 2.0  # e⁻/ADU
    sky: float = 800.0  # ADU per pixel
    read_noise: float = 8.0  # ADU
    saturation: float = 65535.0
    bias: float = 0.0
    seed: int = 104
    variables: dict[int, float] = field(default_factory=dict)  # star index → peak-to-peak amplitude (mag)

    @property
    def target(self) -> tuple[float, float]:
        return float(self.stars[0, 0]), float(self.stars[0, 1])


def make_scene(*, n_stars: int = 60, target_mag: float = 11.0, width: int = 320, height: int = 256,
               scale: float = 1.5, rotation: float = 12.0, seed: int = 104, ra: float = 120.0,
               dec: float = 30.0) -> Scene:
    """A target at the field's centre and N_STARS others between target_mag − 2.5 and + 2.5, well separated."""
    rng = np.random.default_rng(seed)
    f = starfield.Field(ra=ra, dec=dec, scale=scale, rotation=rotation, width=width, height=height)
    w = f.wcs()
    pts = [((width - 1) / 2 + 0.3, (height - 1) / 2 - 0.2)]
    while len(pts) < n_stars + 1:
        x, y = rng.uniform(25, width - 25), rng.uniform(25, height - 25)
        if all(math.hypot(x - a, y - b) > 24 for a, b in pts):
            pts.append((x, y))
    xy = np.array(pts)
    ra_dec = w.all_pix2world(xy, 0)
    mags = np.concatenate([[target_mag], rng.uniform(target_mag - 2.5, target_mag + 2.5, n_stars)])
    return Scene(f, np.column_stack([ra_dec, mags]), seed=seed)


def render(scene: Scene, target_mag: float, *, dx: float = 0.0, dy: float = 0.0, fwhm: float = 3.0,
           frame: int = 0, extra: dict[int, float] | None = None, transparency: float = 1.0) -> np.ndarray:
    """One frame (uint16, row 0 first) with the target at TARGET_MAG, the field shifted by (DX, DY) pixels.
    EXTRA: star index → its magnitude this frame (variables)."""
    rng = np.random.default_rng(scene.seed * 1000 + frame)
    f = scene.field
    x, y = f.wcs().all_world2pix(scene.stars[:, 0], scene.stars[:, 1], 0)
    x, y = x + dx, y + dy
    image = np.full((f.height, f.width), scene.sky, dtype=np.float64)
    sigma = fwhm / 2.3548
    half = int(math.ceil(5 * sigma))
    for i, (xi, yi) in enumerate(zip(x, y)):
        mag = target_mag if i == 0 else (extra or {}).get(i, scene.stars[i, 2])
        total = adu(mag) * transparency
        x0, x1 = max(0, int(xi) - half), min(f.width, int(xi) + half + 2)
        y0, y1 = max(0, int(yi) - half), min(f.height, int(yi) + half + 2)
        if x0 >= x1 or y0 >= y1:
            continue
        # Pixel-integrated Gaussian (error functions), so the flux is exact whatever the sub-pixel position.
        ex = np.array([erf((v + 0.5 - xi) / (sqrt(2) * sigma)) - erf((v - 0.5 - xi) / (sqrt(2) * sigma))
                       for v in range(x0, x1)]) / 2
        ey = np.array([erf((v + 0.5 - yi) / (sqrt(2) * sigma)) - erf((v - 0.5 - yi) / (sqrt(2) * sigma))
                       for v in range(y0, y1)]) / 2
        image[y0:y1, x0:x1] += total * np.outer(ey, ex)
    electrons = rng.poisson(np.clip(image, 0, None) * scene.gain) / scene.gain
    image = electrons + rng.normal(0.0, scene.read_noise, image.shape) + scene.bias
    return np.clip(np.rint(image), 0, scene.saturation).astype(np.uint16)


def transit_depth_at(t_min: np.ndarray, mid: float, duration: float, ingress: float, depth: float) -> np.ndarray:
    """Fractional flux drop of a trapezoidal transit: DEPTH at the bottom, linear ingress and egress of INGRESS
    minutes, total DURATION minutes centred on MID (all minutes)."""
    d = np.abs(t_min - mid)
    half = duration / 2
    out = np.where(d >= half, 0.0, np.where(d <= half - ingress, depth, depth * (half - d) / ingress))
    return out


@dataclass
class Series:
    scene: Scene
    frames: list[np.ndarray]
    times: list[datetime]  # DATE-OBS (start)
    exposure: float
    target_mags: list[float]
    offsets: list[tuple[float, float]]  # each frame's (dx, dy) shift of the field, pixels

    def wcs(self, i: int):
        """Frame I's true WCS (0-based pixels as rendered)."""
        w = self.scene.field.wcs()
        w.wcs.crpix = [w.wcs.crpix[0] + self.offsets[i][0], w.wcs.crpix[1] + self.offsets[i][1]]
        return w


def transit_series(*, frames: int = 80, cadence_s: float = 120.0, exposure: float = 60.0, depth: float = 0.02,
                   mid_min: float = 80.0, duration_min: float = 90.0, ingress_min: float = 15.0,
                   start: datetime = datetime(2026, 3, 14, 3, 0, tzinfo=timezone.utc), seed: int = 104,
                   drift_px: float = 4.0) -> Series:
    scene = make_scene(seed=seed)
    t_mid = np.array([i * cadence_s / 60 + exposure / 120 for i in range(frames)])
    drop = transit_depth_at(t_mid, mid_min, duration_min, ingress_min, depth)
    base = float(scene.stars[0, 2])
    mags = [base - 2.5 * math.log10(1 - d) for d in drop]
    return _series(scene, mags, frames=frames, cadence_s=cadence_s, exposure=exposure, start=start, seed=seed,
                   drift_px=drift_px)


def _series(scene: Scene, mags: list[float], *, frames: int, cadence_s: float, exposure: float, start: datetime,
            seed: int, drift_px: float, extra: list[dict[int, float]] | None = None) -> Series:
    out, times, offsets = [], [], []
    rng = np.random.default_rng(seed + 1)
    for i in range(frames):
        dx = drift_px * i / frames + rng.normal(0, 0.3)
        dy = -0.5 * drift_px * i / frames + rng.normal(0, 0.3)
        fwhm = 3.0 + 0.4 * math.sin(i / 9.0)
        out.append(render(scene, mags[i], dx=dx, dy=dy, fwhm=fwhm, frame=i, extra=extra[i] if extra else None,
                          transparency=1.0 - 0.05 * math.sin(i / 13.0) ** 2))
        times.append(start + timedelta(seconds=i * cadence_s))
        offsets.append((dx, dy))
    return Series(scene, out, times, exposure, mags, offsets)


def variable_series(*, frames: int = 40, cadence_s: float = 300.0, exposure: float = 30.0, amplitude: float = 0.6,
                    period_min: float = 150.0, start: datetime = datetime(2026, 5, 2, 2, 0, tzinfo=timezone.utc),
                    seed: int = 7, variable_comparison: int | None = None, drift_px: float = 3.0) -> Series:
    """A target whose magnitude follows a sine of AMPLITUDE (peak to peak) about its catalogue magnitude.
    VARIABLE_COMPARISON: another star's index that varies too (0.3 mag peak to peak, another period)."""
    scene = make_scene(seed=seed, target_mag=11.5)
    base = float(scene.stars[0, 2])
    t = [i * cadence_s / 60 + exposure / 120 for i in range(frames)]
    mags = [base + amplitude / 2 * math.sin(2 * math.pi * x / period_min) for x in t]
    extra = None
    if variable_comparison is not None:
        m0 = float(scene.stars[variable_comparison, 2])
        extra = [{variable_comparison: m0 + 0.15 * math.sin(2 * math.pi * x / 97.0)} for x in t]
    return _series(scene, mags, frames=frames, cadence_s=cadence_s, exposure=exposure, start=start, seed=seed,
                   drift_px=drift_px, extra=extra)
