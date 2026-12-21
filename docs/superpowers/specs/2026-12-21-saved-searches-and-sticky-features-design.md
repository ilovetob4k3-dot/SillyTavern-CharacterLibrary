# Saved searches, Features that stay on, and Saucepan's custom-provider filter

Date: 2026-12-21 · Status: approved approach (A), design awaiting approval

## Intent

The user browses character sources on their phone (Jiuguan CL app, Character Library's Online tab)
and keeps setting up the same filters by hand. Two kinds of repetition:

- **Toggles that should stay as left.** Saucepan's "Show Locked Definitions" (and the other
  Features-dropdown toggles) reset to off every time the page opens.
- **Whole searches they come back to.** "omegaverse wlw", "straight dark romance", and so on:
  the same tags, excludes, sort and toggles, built up again each time.

On Saucepan they also want to see only companions whose creator allows custom providers,
because those are the ones Character Library can capture (see the Saucepan capture work).

Success: open Saucepan and the Features toggles are as they were left; pick "omegaverse wlw"
from a list and the page runs that exact search; tick one box and only custom-provider
companions are shown.

## Goals

1. **Sticky Features.** Every toggle in a source's Features dropdown keeps its value across
   visits and app restarts until the user changes it.
2. **Saved searches, per source.** Name the current search, save it, run it again from a list,
   delete it. A saved search belongs to one source and holds that source's own filters (tags
   differ between sites, so nothing is shared across sources).
3. **Saucepan: "Custom providers allowed" filter**, as a Features toggle, so it is sticky and can
   be part of a saved search.
4. Works on the phone layout (the Online filter bar is reparented behind the mobile Filters
   button there).

## Non-goals

- Searches that run across several sources at once.
- Making tags, search text or sort sticky: saved searches cover those; the Features toggles
  are the only state that persists on its own.
- Bookmarks / save-for-later cards and lorebooks. Separate design, after this.
- Rolling out to all 11 sources in one go (see Rollout).

## Anti-goals

- A restored search that quietly differs from what was saved (a tag dropped, a toggle lost).
  If part of a saved search cannot be applied (a sort the site removed, say), the user is told.
- Opening a source firing several searches in a row while state is restored.
- Losing cardex's existing presets.

## Constraints

- Character Library settings live in SillyTavern's extension settings (server side, with a
  localStorage fallback) through `getSetting`/`setSetting`; that is where all of this is stored.
- Each source keeps its filter state in its own module variables; there is no shared filter model.
- The base class `BrowseView` (modules/providers/browse-view.js) already has `applyDefaults()`,
  run on first activation, for the settings-modal default sort / hide-owned / hide-possible.
- cardex already has saved searches ("Presets", setting `cardexPresets`) and "restore last
  search" (`cardexLastSearch`, `cardexRestoreLast`). They were built for cardex alone.
- Saucepan's search results do **not** include the provider policy. Verified live 2026-12-21:
  `/api/v1/search` rows carry no `providers_profile` or `external_model_policy`, and the search
  request has no filter for it. The policy is only on the companion detail,
  `GET /api/v2/companions/{id}` → `providers_profile` (`custom_and_vetted` = custom allowed).

## Approaches

- **A. Each source describes its own filters (picked).** Every source implements "read my
  filters / apply these filters"; the saved-search list, storage and sticky Features logic are
  shared in `BrowseView`. Exact round trips, including tag pills and fandoms; costs a small piece
  per source, rolled out one source at a time.
- B. Generic snapshot of the filter bar's form controls. All sources at once, but tag pills are
  not form controls and replaying controls fires searches repeatedly. Rejected: fails on tags,
  the part that matters most.
- C. B plus per-source fixes. Ends up writing A's pieces anyway, with two systems. Rejected.

The user agreed with A.

## Design

### Per-source contract (added to `BrowseView`, opted into per source)

- `getFilterState()` → a plain JSON object describing the current search: whatever the source
  needs (sort, search text, include/exclude tags, fandoms, toggles, …). No functions, Sets
  serialized as arrays.
- `applyFilterState(state, { run })` → set module variables and controls from `state`, refresh
  the button labels/counts, then run one search if `run` is true. Unknown keys are ignored;
  missing keys take the source's defaults. Returns the list of keys it could not apply.
- `getFeatureKeys()` → the keys of `getFilterState()` that are Features toggles (the sticky ones).
- `supportsSavedSearches` → true once a source implements the above.

### Storage

One setting, `browseSaved`:

```json
{
  "saucepan": {
    "features": { "showLocked": true, "customProvidersOnly": true },
    "searches": {
      "omegaverse wlw": { "v": 1, "savedAt": "2026-12-21T…", "state": { … } }
    }
  }
}
```

`v` lets a source migrate an old saved state later.

### Sticky Features

- When a Features toggle changes, the source calls the shared `rememberFeatures()`, which saves
  the `getFeatureKeys()` subset of `getFilterState()` under `features`.
- On first activation (`domRecreated`), after `applyDefaults()` and **before the first load**,
  the base applies the saved `features` with `run: false`, so the first request already uses them
  and nothing loads twice.
- Precedence: saved Features win over the settings-modal defaults; the modal defaults only apply
  while nothing has been saved for that toggle.

### Saved searches UI

- A **Saved** button with a dropdown, next to the source's Features button, rendered by a shared
  helper so it is inside the area the mobile layout reparents (reachable from the phone's
  Filters panel).
- Dropdown: the list of saved searches (run / delete), a name field and **Save current search**.
  Saving an existing name replaces it after a confirm in the dropdown (no browser dialog).
  Same look and behaviour as cardex's current Presets dropdown, which this generalizes.
- Running one: `applyFilterState(state, { run: true })`. If keys could not be applied, a toast
  names them. A saved search's Features values apply for that run and also become the sticky
  Features, since they are the last ones the user chose. *(Design call, not discussed.)*

### Saucepan

State: sort, search text, include/exclude tags, include/exclude fandoms, NSFW, hide-extreme,
hide owned, hide possible, show locked, custom providers only. Creator mode is not part of a
saved search (it is a different view).

Feature keys: hide owned, hide possible, show locked, custom providers only. (NSFW and
hide-extreme are already persisted by their own settings and stay that way.)

**"Custom providers allowed" toggle** in the Features dropdown:

- When on, each result's companion detail is fetched to read `providers_profile`, 4 at a time,
  and cards whose value is not `custom_and_vetted` are hidden as answers arrive. The user's own
  companions always pass (owners can use custom providers on their own companions).
- Ownership comes from the signed-in user's id (Saucepan's `/api/v1/users/me/edit`, fetched once
  per session); without a token, ownership is unknown and only the policy counts.
- Lookups back off on HTTP 429 (wait, then continue at 2 at a time).
- Answers are cached by companion id for the session, and in a small persisted cache (id →
  policy, 7-day lifetime, capped at ~5,000 ids), since a policy rarely changes. *(Design call.)* Cached ids are
  filtered without a request.
- Pages that come back short top up with the existing auto top-up (as for hide owned), within
  its existing limits. A visible note ("Checking which companions allow custom providers…")
  shows while lookups are pending; a failed lookup leaves the card visible with no badge.
- Combined with Show Locked off, results are open-definition companions that allow custom
  providers.

### cardex

cardex moves onto the shared Saved dropdown. On first run, entries in `cardexPresets` are copied
into `browseSaved.cardex.searches` (the old key is left as it is). "Restore last search" stays
cardex-only, as now. cardex's Features keys: hide owned, hide possible, exclude forks.

## Rollout

1. Shared contract, storage, sticky Features, Saved dropdown; Saucepan (with the custom-provider
   filter); cardex migrated.
2. Then one source per change: Chub, JanitorAI, the rest, each implementing the three methods.
   Sources without saved searches keep working as they do now.

## Left to the builder

- Exact names of helpers and CSS classes; reuse cardex's preset styles.
- Where in each source's init the `rememberFeatures()` calls go.
- Test layout: unit tests for each source's state round trip (`applyFilterState(getFilterState())`
  leaves state unchanged) and for the storage/migration; a check of the phone layout.
