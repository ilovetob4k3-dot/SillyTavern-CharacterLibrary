# Saved Searches, Sticky Features and Saucepan's Custom-Provider Filter: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-source saved searches and Features toggles that persist, on Saucepan and cardex, plus a Saucepan "Custom providers allowed" filter.

**Architecture:** Pure modules hold the storage, Saucepan's state shape and the provider-policy lookup (unit-tested with `node --test`). `BrowseView` gains a small opt-in contract (`getFilterState` / `applyFilterState` / `getFeatureKeys`) plus the shared Saved dropdown and sticky-Features hooks; Saucepan and cardex implement the contract. cl-helper gains one route for the signed-in Saucepan user id.

**Tech Stack:** Browser ES modules (Character Library frontend), Node ≥ 20 for tests (`node --test`), Express router (cl-helper).

**Spec:** `docs/superpowers/specs/2026-12-21-saved-searches-and-sticky-features-design.md`

## Global Constraints

- All storage goes through CL's `getSetting` / `setSetting` (SillyTavern extension settings); one setting key: `browseSaved`.
- Shape: `browseSaved[providerId] = { features: {…}, searches: { [name]: { v: 1, savedAt: ISO string, state: {…} } } }`.
- Saved-search names: trimmed, 1–60 characters, compared exactly (case-sensitive), always HTML-escaped when rendered.
- No browser `alert` / `confirm` / `prompt`: replacing a saved name confirms inside the dropdown.
- Policy lookups: 4 at a time; on HTTP 429 wait 5 s then continue 2 at a time; persisted policy cache 7-day lifetime, at most 5,000 ids; `custom_and_vetted` is the only value that allows custom providers; the user's own companions always pass.
- Every cl-helper change bumps `extras/cl-helper/package.json` `version` (this plan: `1.13.1`).
- The Saved button sits in the filter-bar markup the mobile layout reparents (`#onlineFilterArea`), next to the source's Features button.
- Pure modules must not import `core-api.js` or touch `document`, so `node --test` can load them.

## Review Focus

1. **Saved Features fire exactly one load on open.** Opening Saucepan with saved Features issues one search request, already using them. Test: Task 4 Step 1 `activate applies saved features before the first load`.
2. **Part of a saved search no longer applies** (a sort or tag the site dropped): the rest applies, one toast names what didn't. Test: Task 2 `normalize keeps known keys and reports unknown sort`.
3. **Names that are blank, too long, or contain `<>&"`** are rejected / trimmed / escaped. Test: Task 1 `saveSearch rejects blank and trims to 60`, Task 3 `saved list escapes names`.
4. **Lookups fail or get rate-limited:** cards stay visible, no endless top-up, turning the toggle off stops pending lookups. Test: Task 5 `failed lookup leaves card unknown`, `429 slows to 2`, `cancel stops pending lookups`.
5. **cardex migration runs twice or after new saves:** no duplicates, no overwrite of a newer shared entry. Test: Task 1 `migrateCardexPresets is idempotent and never overwrites`.

---

### Task 1: Saved-state storage module

**Files:**
- Create: `modules/providers/saved-browse-state.js`
- Test: `tests/saved-browse-state.test.mjs`

**Interfaces:**
- Produces (all take `store = { get(key), set(key, value) }` so tests pass a Map-backed fake):
  - `BROWSE_SAVED_KEY = 'browseSaved'`
  - `readFeatures(store, providerId) -> object` (`{}` when none)
  - `writeFeatures(store, providerId, features: object) -> void` (replaces the stored features object)
  - `listSearches(store, providerId) -> Array<{ name, savedAt, state }>` sorted by name (`localeCompare`)
  - `getSearch(store, providerId, name) -> { v, savedAt, state } | null`
  - `saveSearch(store, providerId, name, state, now = new Date()) -> { ok: true, name, replaced: boolean } | { ok: false, error: 'empty-name' }`
  - `deleteSearch(store, providerId, name) -> boolean`
  - `migrateCardexPresets(store) -> number` (count copied from `cardexPresets` into `browseSaved.cardex.searches`)

- [ ] **Step 1: Write the failing tests** (`node:test` + `node:assert/strict`):
  - `features round trip per provider`: `writeFeatures(s,'saucepan',{showLocked:true})`; `readFeatures(s,'saucepan')` deep-equals `{showLocked:true}`; `readFeatures(s,'cardex')` deep-equals `{}`.
  - `saveSearch rejects blank and trims to 60`: `'   '` → `{ok:false,error:'empty-name'}`; a 70-char name is stored as its first 60 chars; `'  wlw  '` stored as `'wlw'`.
  - `saveSearch reports replace and keeps v1 shape`: second save of `'wlw'` returns `replaced:true`; stored entry equals `{v:1, savedAt:'2026-12-22T00:00:00.000Z', state}` for `now = new Date('2026-12-22T00:00:00Z')`.
  - `list sorted, delete works`: names `'b','A','a'` list in `localeCompare` order; `deleteSearch` on a missing name returns `false`.
  - `corrupt stored value is treated as empty`: `browseSaved = 'oops'` or `[]` → `listSearches` returns `[]`, `saveSearch` still succeeds.
  - `migrateCardexPresets is idempotent and never overwrites`: with `cardexPresets = {x:{q:'1'}, y:{q:'2'}}` and an existing shared `y`, first call returns `1` (only `x` copied, `y` untouched); second call returns `0`; `cardexPresets` itself unchanged.

- [ ] **Step 2: Run them to see them fail**
  Run: `node --test tests/saved-browse-state.test.mjs` · Expected: FAIL (module not found).

- [ ] **Step 3: Implement the module.** Always write a fresh copy of the whole `browseSaved` object through `store.set` (never mutate the value `store.get` returned).

- [ ] **Step 4: Run the tests** · Expected: all pass.

- [ ] **Step 5: Commit** `git add modules/providers/saved-browse-state.js tests/saved-browse-state.test.mjs && git commit -m "Saved browse state: storage for saved searches and sticky Features"`

---

### Task 2: Saucepan filter-state shape

**Files:**
- Create: `modules/providers/saucepan/saucepan-filter-state.js`
- Test: `tests/saucepan-filter-state.test.mjs`

**Interfaces:**
- Produces:
  - `SAUCEPAN_SORTS` — the `value`s of the sort options list `saucepan-browse.js` builds `#saucepanSortSelect` from (move that list into this module and import it back, so there is one copy).
  - `SAUCEPAN_DEFAULT_STATE = { sort: 'saucepan_new', query: '', tags: [], excludedTags: [], fandoms: [], excludedFandoms: [], nsfw: false, hideExtreme: false, hideOwned: false, hidePossible: false, showLocked: false, customProvidersOnly: false }`
  - `SAUCEPAN_FEATURE_KEYS = ['hideOwned', 'hidePossible', 'showLocked', 'customProvidersOnly']`
  - `normalizeSaucepanState(raw) -> { state, dropped: string[] }` — fills defaults, coerces types (booleans, string query trimmed, arrays of unique non-empty strings), drops unknown keys silently, and puts `'sort'` in `dropped` when `raw.sort` is not in `SAUCEPAN_SORTS` (state then uses the default sort).

- [ ] **Step 1: Write the failing tests:**
  - `defaults from nothing`: `normalizeSaucepanState(undefined).state` deep-equals `SAUCEPAN_DEFAULT_STATE`, `dropped` is `[]`.
  - `normalize keeps known keys and reports unknown sort`: `{ sort: 'gone', tags: ['a','a',''], showLocked: 1, extra: 5 }` → `state.sort === 'saucepan_new'`, `state.tags` deep-equals `['a']`, `state.showLocked === true`, no `extra` key, `dropped` deep-equals `['sort']`.
  - `round trip is stable`: `normalizeSaucepanState(normalizeSaucepanState(x).state).state` deep-equals `normalizeSaucepanState(x).state` for a fully populated `x`.

- [ ] **Step 2: Run** `node --test tests/saucepan-filter-state.test.mjs` · Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** · Expected: pass.
- [ ] **Step 5: Commit** `"Saucepan: filter state shape for saved searches"`

---

### Task 3: Shared contract and Saved dropdown in `BrowseView`

**Files:**
- Modify: `modules/providers/browse-view.js`
- Create: `modules/providers/saved-searches.css` (move the generic parts of `cardex/cardex-browse.css`'s `.cdx-preset*` / `.cdx-presets` rules here as `.browse-saved*`; link it the same way `cardex-browse.css` is linked)
- Create: `modules/providers/saved-searches-view.js` (pure: `renderSavedList`)
- Test: `tests/saved-searches-view.test.mjs`

**Interfaces:**
- Consumes: Task 1's functions.
- Produces on `BrowseView` (defaults make every unconverted source unaffected):
  - `get supportsSavedSearches() -> false`
  - `getFilterState() -> object` (default `{}`)
  - `applyFilterState(state, { run }) -> string[]` (default `[]`; returns keys not applied)
  - `getFeatureKeys() -> string[]` (default `[]`)
  - `renderSavedSearchesControl() -> string` — HTML for button `#<pid>SavedBtn` + dropdown `#<pid>SavedDropdown` (list `#<pid>SavedList`, input `#<pid>SavedName` maxlength 60, button `#<pid>SavedSave`, inline replace confirm row `#<pid>SavedReplace` hidden by default). `<pid>` = `this.provider.id`. Returns `''` when `supportsSavedSearches` is false.
  - `rememberFeatures() -> void` — `writeFeatures(store, pid, pick(getFilterState(), getFeatureKeys()))`.
  - `runSavedSearch(name) -> void` — `applyFilterState(entry.state, { run: true })`, then `rememberFeatures()`; toast `Couldn't apply: <keys>` (warning) when keys come back.
  - In `saved-searches-view.js`: `renderSavedList(entries, pid) -> string` (escapes names; empty-state text `No saved searches yet. Set up a search, name it below and save it.`).
  - `activate()`: when `options.domRecreated` and `supportsSavedSearches`, after `applyDefaults(...)`, call `this.applyFilterState(readFeatures(store, pid), { run: false })`, before the subclass's first load.
  - `init()`: when `supportsSavedSearches`, wire the dropdown (toggle, run, delete, save with in-dropdown replace confirm) and register it with `_registerDropdownDismiss`.
  - The `store` passed to Task 1 functions is `{ get: CoreAPI.getSetting, set: CoreAPI.setSetting }`.

- [ ] **Step 1: Write the failing tests** for the pure helper: `saved list escapes names` (`'<b>&"x'` renders as `&lt;b&gt;&amp;&quot;x` in both the label and `data-saved`), `empty list shows the empty text`.
- [ ] **Step 2: Run** `node --test tests/saved-searches-view.test.mjs` · Expected: FAIL.
- [ ] **Step 3: Implement** `renderSavedList` and the `BrowseView` members above.
- [ ] **Step 4: Run** all tests: `node --test tests/*.test.mjs` · Expected: pass.
- [ ] **Step 5: Commit** `"BrowseView: saved-search contract, Saved dropdown and sticky Features"`

---

### Task 4: Saucepan implements the contract

**Files:**
- Modify: `modules/providers/saucepan/saucepan-browse.js`
- Test: `tests/saucepan-browse-state.test.mjs` (loads the browse module with the same stubs as `jg-test/sp-front.test.mjs`: a minimal `document`/`window`, `core-api.js` imported first)

**Interfaces:**
- Consumes: Task 2 (`normalizeSaucepanState`, `SAUCEPAN_FEATURE_KEYS`), Task 3 contract.
- Produces: `SaucepanBrowseView` with `supportsSavedSearches = true`; `getFilterState()` reads the module variables (`saucepanSortMode`, `saucepanSearchQuery`, `saucepanActiveTags`, `saucepanExcludedTags`, `saucepanActiveFandoms`, `saucepanExcludedFandoms`, `saucepanNsfwEnabled`, `saucepanHideExtreme`, `saucepanFilterHideOwned`, `saucepanFilterHidePossible`, `saucepanShowLocked`, new `saucepanCustomProvidersOnly`); `applyFilterState()` normalizes, sets them, updates `#saucepanSearchInput`, sort select, tag/fandom buttons (`updateTagsButton`, `updateFandomsButton`), NSFW toggle, Features checkboxes and `updateFiltersButtonState()`; persists `saucepanNsfw` / `saucepanHideExtreme` through their existing settings; with `run: true` resets to page 1, leaves creator mode, and calls `loadCharacters(false)` once. `getFeatureKeys()` returns `SAUCEPAN_FEATURE_KEYS`.

- [ ] **Step 1: Write the failing tests:**
  - `state round trip`: set a populated state with `applyFilterState(x, { run: false })`; `getFilterState()` deep-equals `normalizeSaucepanState(x).state`.
  - `activate applies saved features before the first load`: with `browseSaved.saucepan.features = { showLocked: true }` and `searchSaucepan` stubbed to record its options, `activate(container, { domRecreated: true })` → exactly one recorded call, with locked definitions included.
  - `run:true loads once`: `applyFilterState(x, { run: true })` → one `searchSaucepan` call.
- [ ] **Step 2: Run** `node --test tests/saucepan-browse-state.test.mjs` · Expected: FAIL.
- [ ] **Step 3: Implement** the three methods; add `this.rememberFeatures()` (via the module's `view` reference) to the change handlers of hide owned, hide possible, show locked and the new custom-providers checkbox; put `${this.renderSavedSearchesControl()}` right after the Features `.browse-more-filters` block; include custom providers in `updateFiltersButtonState()`'s count.
- [ ] **Step 4: Run** `node --test tests/*.test.mjs` · Expected: pass.
- [ ] **Step 5: Commit** `"Saucepan: saved searches and sticky Features"`

---

### Task 5: Provider-policy lookup and the "Custom providers allowed" filter

**Files:**
- Create: `modules/providers/saucepan/saucepan-policy.js`
- Modify: `modules/providers/saucepan/saucepan-browse.js`, `modules/providers/saucepan/saucepan-api.js`, `extras/cl-helper/index.js`, `extras/cl-helper/package.json` (→ `1.13.1`)
- Test: `tests/saucepan-policy.test.mjs`

**Interfaces:**
- Produces:
  - `allowsCustomProviders(profile: string) -> boolean` (`profile === 'custom_and_vetted'`)
  - `createPolicyLookup({ fetchProfile: (id) => Promise<string>, store: { get(), set(v) }, now = Date.now, ttlMs = 7*24*3600*1000, max = 5000, concurrency = 4, sleep = (ms) => Promise })` →
    - `known(id) -> 'yes' | 'no' | undefined`
    - `check(ids: string[], onAnswer: (id, 'yes'|'no'|'unknown') => void) -> { cancel(): void, done: Promise<void> }` — skips ids already known; a rejected `fetchProfile` answers `'unknown'` and is not cached; an error with `status === 429` sleeps 5000 ms, retries that id, and lowers concurrency to 2 for the rest of that `check`.
    - Persisted entries `{ [id]: { p: profile, t: epochMs } }`, expired ones ignored, oldest evicted beyond `max`.
  - `saucepan-api.js`: `fetchSaucepanCompanionPolicy(id) -> Promise<string>` (from `fetchSaucepanCompanion(id).providers_profile`, `''` when absent) and `fetchSaucepanMe() -> Promise<{ id: string } | null>` (calls cl-helper `GET /saucepan-me`; `null` on any failure, including 404 from an older cl-helper).
  - cl-helper: `GET /saucepan-me` → `GET https://saucepan.ai/api/v1/users/me/edit` with the stored token; responds `{ id, handle }` or `{ error }` with the upstream status.
  - Browse: module variable `saucepanCustomProvidersOnly`; Features checkbox `#saucepanCustomProvidersOnly` labelled `Custom providers allowed` (section "Content:"), title `Only companions whose creator allows custom (unvetted) providers, which Character Library can capture`; persisted policy cache in setting `saucepanPolicyCache`.

- [ ] **Step 1: Write the failing tests** (fake `fetchProfile`, fake clock, instant `sleep`):
  - `only custom_and_vetted allows`: `allowsCustomProviders('custom_and_vetted') === true`; `'vetted_only'`, `'internal_only'`, `''` → `false`.
  - `answers and caches`: ids `a` (`custom_and_vetted`), `b` (`vetted_only`) → `onAnswer` gets `a:'yes'`, `b:'no'`; a second `check` makes no new fetches.
  - `failed lookup leaves card unknown`: rejected fetch → `'unknown'`, `known(id) === undefined`.
  - `429 slows to 2`: first call rejects with `{status:429}` → `sleep` called with `5000`, the id is retried and answered, never more than 2 in flight afterwards.
  - `cancel stops pending lookups`: 10 ids, `cancel()` after the first answer → no `onAnswer` after cancel, `done` resolves.
  - `concurrency 4`: never more than 4 in flight.
  - `expired and capped`: an entry older than 7 days is refetched; with `max = 3`, storing 4 ids keeps the 3 newest.
- [ ] **Step 2: Run** `node --test tests/saucepan-policy.test.mjs` · Expected: FAIL.
- [ ] **Step 3: Implement** `saucepan-policy.js`, the two API functions and the cl-helper route + version bump.
- [ ] **Step 4: Wire the filter in `saucepan-browse.js`:** in `renderGrid`, when `saucepanCustomProvidersOnly` is on, keep a card if it is the user's own (`author_id === me.id`, `me` from `fetchSaucepanMe()` once per session) or `known(id) === 'yes'`; hide `'no'`; for undecided cards start one `check(...)` per render pass (cancel the previous one) and on each answer hide/show that card in place and add the visible count to the top-up total. Show `Checking which companions allow custom providers…` in the grid status while a check is running. Turning the toggle off cancels the check and re-renders. The existing top-up limit (3 chained fetches) is unchanged.
- [ ] **Step 5: Run** `node --test tests/*.test.mjs && (cd extras/cl-helper && node --test test/*.mjs)` · Expected: pass.
- [ ] **Step 6: Commit** `"Saucepan: Custom providers allowed filter; cl-helper 1.13.1 /saucepan-me"`

---

### Task 6: cardex on the shared Saved dropdown

**Files:**
- Modify: `modules/providers/cardex/cardex-browse.js`, `modules/providers/cardex/cardex-browse.css`
- Test: `tests/cardex-browse-state.test.mjs` (same stub approach as Task 4)

**Interfaces:**
- Consumes: Task 1 `migrateCardexPresets`, Task 3 contract.
- Produces: `CardexBrowseView` with `supportsSavedSearches = true`; `getFilterState()` = `{ ...normalizeCardexSearch(cdxSearch), hideOwned: cdxHideOwned, hidePossible: cdxHidePossible }`; `applyFilterState(state, { run })` sets `cdxSearch` (via `normalizeCardexSearch`), the two hide flags, calls `writeSearchIntoForm()`, and `runSearch()` when `run`; `getFeatureKeys()` = `['hideOwned', 'hidePossible', 'excludeForks']`.
- `init()` calls `migrateCardexPresets(store)` once. The old `#cdxPresetsBtn` dropdown, `readPresets/savePreset/loadPreset/deletePreset/renderPresetList` are removed; the `filters:` entry in the mobile button map (`filters: 'cdxPresetsBtn'`) points at `cdxSavedBtn`. "Restore last search" (`cardexLastSearch`, `cardexRestoreLast`) is unchanged and runs before saved Features are applied.

- [ ] **Step 1: Write the failing tests:** `state round trip` (as Task 4); `old presets appear in the Saved list` (`cardexPresets = { wlw: {...} }` → after `init()`, `listSearches(store,'cardex')` has `wlw`).
- [ ] **Step 2: Run** · Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --test tests/*.test.mjs` · Expected: pass.
- [ ] **Step 5: Commit** `"cardex: move presets onto the shared Saved dropdown"`

---

### Task 7: End-to-end check at phone size, then ship

**Files:** none new (fixes go back into the owning task's files).

- [ ] **Step 1: Run CL in a local SillyTavern 1.20.1** (`/tmp/sttest` from the APK work, or a fresh `tools/stage_st_bundle.sh` bundle unzipped) with this repo copied into `data/default-user/extensions/` and cl-helper from `extras/cl-helper` in `plugins/`.
- [ ] **Step 2: Drive it with headless Chrome** (`/usr/bin/google-chrome`, puppeteer from npm) at a 390×844 viewport with CL's mobile layout: on cardex, save a search, reload the page, confirm Features and the Saved list survived and running the saved search issues one request; screenshot the Saved dropdown inside the mobile Filters panel. Expected: all three hold; screenshot shows the dropdown fully on screen.
- [ ] **Step 3: Saucepan without a token** opens with saved Features applied and the custom-providers checkbox present (live Saucepan results need the user's token, so the user checks those on the phone).
- [ ] **Step 4: Run every test suite** `node --test tests/*.test.mjs && (cd extras/cl-helper && node --test test/*.mjs)` · Expected: pass.
- [ ] **Step 5: Push** to `origin main`; tell the user to update Character Library, then use **Update plugin files** for cl-helper 1.13.1 and restart.
