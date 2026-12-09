---
id: T-058
title: Equipment UI: inventory, imaging train builder, sites
milestone: M8 Observers and equipment
status: done
depends: [T-057]
size: L
model: sonnet
human_input: none
---
# T-058: Equipment UI: inventory, imaging train builder, sites

## Goal
Observers manage their equipment at `/equipment`: an inventory by kind, imaging trains built from it with a live capability panel, and their observing sites, all compact and label-left.

## Background
Design: `docs/design/equipment.md` §7 (UI) and §4.1 (what the panel shows); `docs/design/ui.md` (primitives, tokens, page widths). The API is T-057; the math is `shared/equipment` (T-056), so the panel recomputes locally as you choose slots.

## Scope
1. **Navigation:** left-nav item **Equipment** → `/equipment`, `access: { feature: 'observers', permission: 'observer' }` in `site/src/features/nav.ts`; the route is gated the same way (not found otherwise).
2. **Inventory tab** (all ten kinds in §3, including timing devices and spectrographs; every form starts with an **Identity** group: name, brand, model, hardware revision; camera fields then grouped as Sensor, Speed and timing, Noise and QE). The inventory table shows brand, model and revision; the train builder's selects use `displayName(item)` from `shared/equipment`: a compact table grouped by kind (name, brand/model, key numbers); **Add item** picks a kind, then a label-left form with only that kind's fields, units beside the controls, errors from the shared validation; edit and delete (in-use delete shows the API's list of trains).
3. **Imaging trains tab:** a list of trains with focal length, f/, "/px, FOV, filters and a sampling badge; the builder has one select per slot (filtered by kind; the wheel's slots each pick a filter of the wheel's size) beside a **capability panel** that updates live, showing every §4.1 value and the payload and sampling states with their reasons.
4. **Sites tab:** name, latitude and longitude, permanent or temporary, MPC code, elevation, Bortle or SQM, seeing, horizon (minimum altitude; optional per-direction), time zone (a searchable select of IANA names). A note under the location: "Only you can see this. It's stored encrypted."
5. **Profile tab** (§5.1): AAVSO code, programs, travel distance, availability (weekdays, blackout ranges). Optional fields show a short note on what they're used for ("Some occultation requests need you to travel to the path").
6. **Unknowns are visible:** the train list and panel show `unknown` values ("timing: not entered") with a link to the field, since request matching treats unknown as not satisfied (`science-requests.md` §5).
7. **Usage:** add `/equipment` to `BEACON_ROUTES` and `api/src/lib/usage-pages.ts` (page pattern only).
8. **Tests:** nav item hidden with the flag off or without `observer`; each kind's form shows only its fields and the shared errors; the builder filters by kind and the panel matches `computeCapabilities` for a fixture; in-use delete shows the trains; sites form round-trips.

## Out of scope
- Request matching and any researcher-facing view.

## Acceptance criteria
- [x] Scope 1–5 work with the tests in Scope 6; everything uses the `site/src/ui` primitives and passes `lint:css`.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Item and site editing needs no unsaved-changes warning yet (the researcher form has one); add if wanted.
- Delete confirmations use `window.confirm`; move to the `Dialog` primitive with the rest of the app's destructive flows.

## Progress log

- 2026-12-09: Built `/equipment` (site/src/equipment: Inventory, Imaging trains, Sites, Profile tabs). Left-nav item and gated route (`observers` flag + `observer` permission); `/equipment` added to `BEACON_ROUTES` and `api/src/lib/usage-pages.ts`. Item forms come from per-kind field lists (`fields.ts`) validated with `validateItem`; the train builder validates with `validateTrain` and the live panel uses `computeCapabilities` (same shared code as the API). Unknown values are listed in the train list and panel with an "Enter it" link that opens the item or site. Tests in `EquipmentPage.test.tsx` (nav gating, each kind's form and shared errors, kind-filtered selects and panel vs `computeCapabilities`, in-use delete, site round trip, profile, axe). Verify: `npm --prefix site run lint:css` ok, `npm --prefix site test` ok (223), `tools/ci.sh` CI OK. No deviations. Earlier interrupted run left no changes, so work started fresh.
