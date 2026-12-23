# Search and Filter Sheet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Saucepan and cardex filter panels with one shared filter sheet, a strip of active-filter chips and a saved-search row, holding every filter each site's API accepts.

**Architecture:** Pure, node-tested modules hold each source's state and logic:
- normalising and migration;
- state → request;
- state → chips;
- sheet actions → new state.

They live in `saucepan-filter-state.js`, `cardex-filters.js` and `filter-sheet/sheet-model.js`. A small DOM controller (`filter-sheet/filter-sheet.js`) renders the sheet from a per-source section list. It reuses CL's existing phone bottom sheet (`.mobile-sheet-overlay`, its drag-to-dismiss and its back-button guard), and on wide screens shows the same content as a right-hand panel. `BrowseView` gains a small contract so any source can opt in later.

**Tech Stack:**
- Plain ES modules and DOM; no framework, matching CL.
- Tests: `node --test tests/*.test.mjs`, with `tests/helpers/browse-env.mjs`.
- Phone-size browser check: `/home/claude/e2e` (puppeteer) against the test SillyTavern in `/tmp/sttest` on port 8123.

**Spec:** `docs/superpowers/specs/2026-12-22-search-and-filter-sheet-design.md` (approved 2026-12-22).

## Global Constraints

- Only Saucepan (`saucepan`) and cardex (`cardexzip`) move onto the sheet. Every other source, and CL's source dropdown, are untouched.
- Every option shipped is one the source's API was shown to apply. Saucepan's are confirmed in Task 1, and any it ignores are left out. cardex's were confirmed on 2026-12-22 (spec table).
- cardex sends `author` / `any_author` / `not_author` only as `source/handle`, never together, at most 20. `any_tags` + `tags` together hold at most 20 tags.
- cardex's own defaults (min 300 tokens, cover required) are never hidden behaviour. They show as "(default)" chips, and removing one sends `min_tokens=0` or `has_cover=false`.
- Nothing is removed from results by CL's own judgement. Filters are the user's choice only.
- No card badges are added (Custom OK / Locked existed only in the prototype).
- Never commit `/home/claude/cl-capture/secrets.json`, `/home/claude/cl-capture/inbox.txt` or any signing key. Don't file issues with the upstream CL author.
- cl-helper (`extras/cl-helper`) bumps its version on any change. This plan expects none.
- Bump `manifest.json` to `7.3.0` in the last task.
- Test command for every task: `node --test tests/*.test.mjs`, which must stay green (35 at start) before each commit.

## Review Focus

1. **Android back closes the sheet without going through its close button.** CL's back handler hides `.mobile-sheet-overlay` directly. Pending changes must still run the search. Covered in Task 5 by a `MutationObserver` on the overlay's `hidden` class, and checked in Task 12.
2. **Old saved searches must load.**
   - cardex v1 entries (`author` as a plain name, `anyTags` groups, `kind: 'both'`, the `excludeForks` feature key).
   - Saucepan entries with `saucepan_new` / `saucepan_trending` / `saucepan_popular`, `hideExtreme`, `showLocked`.
   - Each loads, and drops only what can't map, saying so once (Tasks 7 and 10).
3. **cardex requests the API would refuse or misread:**
   - `fields` or `sort` in semantic mode, `page` > 10 in semantic mode;
   - `relevance` with no words;
   - author lists in both modes;
   - Chub flags while another source is included (Task 7 tests).
4. **Lookups and the live count arriving out of order.** A slow reply for an old query must never replace a newer one: each lookup carries a token, as `saucepanLoadToken` does (Tasks 8 and 9).
5. **Saucepan "Creators: Followed / Not followed" with no Saucepan session:** hidden, and never sent (Task 11).

---

### Task 1: Confirm Saucepan's filters live

Saucepan's search answers only a signed-in session (an anonymous request returns `auth.permission_denied`). This task runs in the user's own signed-in browser on saucepan.ai.

**Files:**
- Create: `docs/superpowers/specs/2026-12-22-saucepan-filter-check.md`

**Interfaces:**
- Produces:
  - the list of confirmed fields that Tasks 10 and 11 use. Any field marked "ignored" there is left out of `saucepanSearchBody` and the sheet;
  - `SAUCEPAN_TAG_LIST` and `SAUCEPAN_CW_TAGS` in `modules/providers/saucepan/saucepan-tag-list.js`.

Fields and values to check. They come from Saucepan's site code, `s1.js` on saucepan.ai, fetched 2026-12-22:

| Filter | Body |
|---|---|
| Tags (groups) | `cnf_tags: [["a"],["b"]]` (all), `[["a","b"]]` (any) |
| Exclude tags | `excluded_tags` |
| New (Unfiltered) | `order_by: "created_unfiltered"` |
| Sorts | `order_by` ∈ trending, popularity, created, created_unfiltered, updated, portrait_count, lorebook_count, group_count, scenario_count, random, name; plus `asc` |
| Multi-portrait | `min_portrait_count: 1` |
| Collections | `min_group_count: 1` |
| Lorebooks | `min_lorebook_count: 1` |
| Scenarios | `min_scenario_count: 2` |
| Playbooks | `has_playbook: true` |
| Music | `has_music: true` |
| Group chats | `group_chat_filter` ∈ any_pairing, same_creator, same_collection (omit for any) |
| Creators | `creator_follow_filter` ∈ following, not_following (omit for all) |
| Extra spicy | `extra_spicy` null / true / false |
| Posted | `posted_at_from` / `posted_at_to` as `YYYY-MM-DD` |

- [ ] **Step 1:** Ask the user to open saucepan.ai, signed in, in Claude in Chrome. Perform one search there. Read that request with `read_network_requests` to get its exact URL and body.
- [ ] **Step 2:** In the same tab, use `javascript_tool` to replay that search with `fetch`, the way the page sends it, once per row of the table: change one field only, with `limit: 24`. Record the `total_count` and the first 3 ids next to a baseline run.
  Expected: each field changes the total or the order. A field that changes nothing, or that returns an error, is marked "ignored".
- [ ] **Step 3:** Write the results table into the check document, one row per field: field, value, baseline total, total, applied yes/no.
- [ ] **Step 3b:** Extract Saucepan's full tag list from `s1.js`:
  - the taxonomy behind `GY()`, the roots and their children used by `Td()`;
  - the content-warning list `tmn`.

  Write it to `modules/providers/saucepan/saucepan-tag-list.js` as `export const SAUCEPAN_TAG_LIST = [{slug, label, parent|null}]` and `export const SAUCEPAN_CW_TAGS = [...]`. Note in the check document how many tags it holds against `SAUCEPAN_KNOWN_TAGS` in `saucepan-browse.js`.
- [ ] **Step 4:** Commit.

```bash
git add -- docs/superpowers/specs/2026-12-22-saucepan-filter-check.md modules/providers/saucepan/saucepan-tag-list.js && git commit -m "Saucepan filter fields checked live; full tag list" -- docs/superpowers/specs/2026-12-22-saucepan-filter-check.md modules/providers/saucepan/saucepan-tag-list.js
```

---

### Task 2: Saved-search storage: rename, duplicate, restore

**Files:**
- Modify: `modules/providers/saved-browse-state.js`
- Test: `tests/saved-browse-state.test.mjs`

**Interfaces:**
- Produces:
  - `renameSearch(store, providerId, oldName, newName) → {ok: true, name} | {ok: false, error: 'empty-name'|'exists'|'missing'}`
  - `duplicateSearch(store, providerId, name) → {ok: true, name} | {ok: false, error: 'missing'}`. The new name is `"<name> copy"`, then `"<name> copy 2"`, `"<name> copy 3"`, and so on.
  - `restoreSearch(store, providerId, name, entry) → void`. It puts back a deleted entry exactly as stored (`v`, `savedAt`, `state`), for Undo.

- [ ] **Step 1: Write the failing tests**

```js
test('rename keeps the state and refuses clashes', () => {
    saveSearch(store, 'p', 'a', { q: 1 }); saveSearch(store, 'p', 'b', { q: 2 });
    assert.deepEqual(renameSearch(store, 'p', 'a', 'b'), { ok: false, error: 'exists' });
    assert.deepEqual(renameSearch(store, 'p', 'a', '  '), { ok: false, error: 'empty-name' });
    assert.deepEqual(renameSearch(store, 'p', 'zz', 'c'), { ok: false, error: 'missing' });
    assert.deepEqual(renameSearch(store, 'p', 'a', 'c'), { ok: true, name: 'c' });
    assert.deepEqual(getSearch(store, 'p', 'c').state, { q: 1 });
    assert.equal(getSearch(store, 'p', 'a'), null);
});
test('duplicate picks the next free copy name', () => {
    saveSearch(store, 'p', 'x', { q: 1 });
    assert.equal(duplicateSearch(store, 'p', 'x').name, 'x copy');
    assert.equal(duplicateSearch(store, 'p', 'x').name, 'x copy 2');
});
test('restore puts a deleted entry back exactly', () => {
    saveSearch(store, 'p', 'r', { q: 9 }, new Date('2026-01-01T00:00:00Z'));
    const entry = getSearch(store, 'p', 'r'); deleteSearch(store, 'p', 'r');
    restoreSearch(store, 'p', 'r', entry);
    assert.deepEqual(getSearch(store, 'p', 'r'), entry);
});
```

- [ ] **Step 2:** Run `node --test tests/saved-browse-state.test.mjs`. Expected: FAIL (`renameSearch` is not exported).
- [ ] **Step 3:** Implement the three functions, using the module's `readProvider`, `writeProvider` and `cleanName`. Each write is a fresh object, as the module already does.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -am "Saved searches: rename, duplicate, restore"`.

---

### Task 3: Shared sheet model: chips, saved-row decisions

**Files:**
- Create: `modules/providers/filter-sheet/sheet-model.js`, `modules/providers/filter-sheet/tag-groups.js`
- Test: `tests/sheet-model.test.mjs`, `tests/tag-groups.test.mjs`

**Interfaces:**
- Produces:
  - Type `Chip = { id: string, label: string, tone: 'include'|'exclude'|'neutral'|'default', patch: object }`. The `patch` is merged into the state when the chip's ✕ is tapped.
  - `realChipCount(chips) → number`: chips whose tone is not `'default'`.
  - `showClearAll(chips) → boolean`: `realChipCount >= 2`.
  - `renderChipStrip(chips, { defaultLine, editedName }) → string`.
    - When there are no chips and no edited search, it renders `<div class="fs-default-line">` with `defaultLine`.
    - Otherwise: one `<span class="fs-chip fs-chip--<tone>" data-chip="<id>">` per chip, containing a `<button class="fs-chip-x" data-chip-x="<id>" aria-label="Remove <label>">`.
    - Then `<button class="fs-clear-all">` when `showClearAll` is true.
    - Then `<span class="fs-edited">“<name>” · edited <button class="fs-update">Update</button></span>` when `editedName` is set.
  - `savedTapAction({ tapped, activeName, isEdited }) → 'run'|'off'`. It returns `'off'` only when `tapped === activeName && !isEdited`.
  - `renderSavedRow(entries, activeName) → string`.
    - One `<button class="fs-saved-chip" data-saved="<name>" aria-pressed="<bool>">` per entry, in `listSearches` order.
    - Then `<button class="fs-saved-new">+ Save</button>`.
    - All text is escaped.
  - `sameState(a, b, normalize) → boolean`: `JSON.stringify(normalize(a)) === JSON.stringify(normalize(b))`.
- Produces, in `tag-groups.js` (shared by cardex and Saucepan):
  - Type `TagKeys = { inc, exc, groups }`: the state keys for must-have, must-not and Any-of groups. cardex uses `{inc:'tags', exc:'notTags', groups:'anyTags'}`; Saucepan uses `{inc:'tags', exc:'excludedTags', groups:'anyTags'}`.
  - `tagPlace(state, keys, slug) → 'inc'|'exc'|'or'|null`
  - `applyTagOp(state, keys, {op, tag, target}, {max = 20} = {}) → {state, error?: 'max'}`.
    - **plus / minus** toggle the tag in `inc` / `exc`, after removing it from every other place.
    - **or** on a grouped tag ungroups it.
    - **orWith `{group:i}`** adds the tag to group `i`.
    - **orWith `{tag:t}`** removes `t` from `inc` and adds the group `[t, slug]`.
    - **ungroup** removes the tag from its group.
    - A group left with one tag becomes an `inc` entry.
    - Adding past `max` tags in all returns the state unchanged, with `error: 'max'`.
  - `orTargets(state, keys, slug) → [{label, target}]`: the groups not holding `slug` (`label` "a or b") and the `inc` tags other than `slug`.

- [ ] **Step 1: Write the failing tests**
  - `renderChipStrip([], { defaultLine: 'Newest added · all cards' })` contains `fs-default-line` and the line.
  - Two neutral chips plus one default chip: `realChipCount` is 2, and the markup contains `fs-clear-all`. One neutral chip plus one default chip: no `fs-clear-all`.
  - A chip labelled `<b>` is escaped (`&lt;b&gt;`).
  - `savedTapAction`:
    - `{tapped:'a', activeName:'a', isEdited:false}` → `'off'`;
    - `{tapped:'a', activeName:'a', isEdited:true}` → `'run'`;
    - `{tapped:'b', activeName:'a', isEdited:false}` → `'run'`.
  - `renderSavedRow([{name:'x'},{name:'y'}], 'y')` has `aria-pressed="true"` only on `y`, and ends with `fs-saved-new`.
  - `tag-groups` cases, using cardex keys:
    - plus `knight`, then orWith `elf` → `{tag:'knight'}` gives `anyTags [['knight','elf']]` and `tags []`;
    - orWith `royalty` → `{group:0}` gives three members;
    - ungrouping `royalty` and `elf` leaves `tags ['knight']` and `anyTags []`;
    - minus on a grouped tag moves it to `notTags`;
    - the 21st tag returns `error 'max'`.
- [ ] **Step 2:** Run `node --test tests/sheet-model.test.mjs tests/tag-groups.test.mjs`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `sheet-model.js` as specified. Reuse the escape helper pattern from `saved-searches-view.js`.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git add modules/providers/filter-sheet tests/sheet-model.test.mjs && git commit -m "Filter sheet: chips and saved-row model"`.

---

### Task 4: Sheet sections (markup)

**Files:**
- Create: `modules/providers/filter-sheet/sheet-sections.js`
- Test: `tests/sheet-sections.test.mjs`

**Interfaces:**
- Produces `renderSections(sections, state, lookups) → string`.
- Every control carries `data-fs-action`, which the controller in Task 5 turns into an action object:
  - `set` (with `data-key`, plus `data-value`, or the control's value);
  - `toggle` (`data-key`);
  - `tag` (`data-op` ∈ plus|minus|or|orWith|ungroup, `data-tag`, `data-target-group` | `data-target-tag`);
  - `author` (`data-op` ∈ toggle|mode, `data-id` | `data-value`);
  - `source` (`data-op` ∈ toggle|mode, `data-value`);
  - `date` (`data-key`, `data-part` ∈ preset|from|to);
  - `more` (`data-key`).
- Section types and their fields:
  - `{type:'search', key, placeholder}`
  - `{type:'segmented', key, options:[{value,label}], help?: (state)=>string}`
  - `{type:'select', key, label, options:[{value,label}], help?, disabled?: (state)=>boolean, note?: (state)=>string}`
  - `{type:'switches', items:[{key,label,hint}]}`
  - `{type:'chipToggles', items:[{key,label}]}`
  - `{type:'checkChips', key, options:[{value,label}], disabled?}`: a multi-select written as chips (cardex "Search in").
  - `{type:'triList', tabs?:[{id,label}], rowsKey}`: Saucepan tags and fandoms. Rows come from `lookups[rowsKey]` as `[{value,label,state:'inc'|'exc'|null}]`.
  - `{type:'tagPicker', key}`: rows from `lookups.tags` as `[{slug,label,count,matched?,place}]`, plus `lookups.tagTargets(slug)` and `lookups.tagsMore`.
  - `{type:'authorPicker', key}`: rows from `lookups.authors` as `[{id,name,site,count,on}]`.
  - `{type:'includeExclude', key, options, extra?:[{key,label,enabled:(state)=>boolean}]}`: cardex Sources.
  - `{type:'dateRange', key, label, presets:[{value,label}]}`: state value `{preset, from, to}`; "Custom range…" shows two `<input type="date">`.
  - `{type:'group', title, note?, sections:[...]}`
  - `{type:'saved'}`: the saved rows with ⋯ buttons (`data-fs-action="savedMenu"`).
- Copy as in the prototype, e.g.:
  - tag-picker legend "+ must have · or any of · − must not";
  - "or with";
  - "Tap + on one tag first, then “or” here to group them.";
  - "No author filter set";
  - author placeholders "Add an author…" / "Add another author…" / "Author to leave out…" / "Leave out another author…";
  - Sources help "The sites a card is listed on. Include: cards on any of the chosen sites. Exclude: cards on none of them."

- [ ] **Step 1: Write the failing tests.** One test per section type: render a minimal spec and state, and assert the data attributes and the visible text. Specifically:
  - a `tagPicker` row for a grouped tag has `aria-pressed="true"` on its `or` button;
  - a `dateRange` with `preset:'custom'` renders two date inputs;
  - an `includeExclude` in mode `out` marks only excluded values as checked;
  - `select` with `disabled(state)` true renders `disabled`;
  - all labels are escaped.
- [ ] **Step 2:** Run `node --test tests/sheet-sections.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement the renderers. Use plain template strings with the shared escape helper and BEM classes `fs-…`.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -m "Filter sheet: section markup"` (after `git add`).

---

### Task 5: Sheet controller and styles

**Files:**
- Create: `modules/providers/filter-sheet/filter-sheet.js`, `modules/providers/filter-sheet/filter-sheet.css`
- Modify: wherever CL loads provider CSS. Add `filter-sheet.css` the same way `saved-searches.css` is loaded: `grep -rn "saved-searches.css"` to find it.
- Test: `tests/filter-sheet.test.mjs` (action parsing only; the DOM behaviour is checked in Task 12)

**Interfaces:**
- Consumes: `renderSections` (Task 4); `renderSavedRow` (Task 3).
- Produces `class FilterSheet`, with constructor options:
  - `id`, `title`;
  - `sections`;
  - `getState()`;
  - `reduce(state, action) → state`;
  - `lookups(state) → object`;
  - `onCommit(state)`: runs the search;
  - `countText(state) → Promise<string>|string`;
  - `onSavedMenu(name)`;
  - `onReset()`.
- Methods:
  - `open()`: renders, then on phones (`html.cl-mobile`) opens as `.mobile-sheet-overlay` > `.mobile-sheet.fs-sheet`, through the same open path as `openSheet` (add the `open` class, call `window.pushOverlayGuard?.()`); on wider screens opens `.fs-panel` on the right, about 420px.
  - `close(commit = true)`
  - `refresh()`: re-renders the body and keeps its scroll position.
  - `isOpen()`
- Produces `parseAction(el) → action` (exported for the test): it reads the `data-fs-*` attributes defined in Task 4.
- Behaviour:
  - Header: handle, title, Reset, ✕. Sticky footer: **Show N results**, with N from `countText` and the latest request winning (a token).
  - Changes apply as you make them: `reduce`, then `refresh`. `onCommit` runs once, on close, if the state changed since `open()`.
  - Close routes: ✕, backdrop (`overlay._closeFn`), drag (CL's `setupBottomSheetDismiss` already calls `overlay._closeFn`), Show results, and Android back. Back hides the overlay directly (`library-mobile.js` ~line 1302), so a `MutationObserver` on the overlay's `class` treats gaining `hidden` as `close(true)`.

- [ ] **Step 1: Write the failing test** for `parseAction`, using fake elements `{ dataset: {...}, value, checked }`:
  - `{fsAction:'tag', op:'orWith', tag:'elf', targetGroup:'0'}` → `{type:'tag', op:'orWith', tag:'elf', target:{group:0}}`
  - `{fsAction:'set', key:'sort'}` with `value:'name'` → `{type:'set', key:'sort', value:'name'}`
  - `{fsAction:'toggle', key:'excludeForks'}` → `{type:'toggle', key:'excludeForks'}`
- [ ] **Step 2:** Run `node --test tests/filter-sheet.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement `FilterSheet` and the CSS. Use CL's theme variables, as `saved-searches.css` does. Touch targets are at least 44px.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -m "Filter sheet: controller and styles"` (after `git add`).

---

### Task 6: BrowseView contract, the top area, phone pill and desktop panel

**Files:**
- Modify: `modules/providers/browse-view.js`, `modules/providers/provider-registry.js`, `app/library-mobile.js`, `modules/providers/saved-searches.css`
- Test: `tests/browse-sheet-contract.test.mjs`

**Interfaces:**
- Consumes: `FilterSheet` (Task 5); `sheet-model.js` (Task 3); the Task 2 storage functions.
- Produces, on `BrowseView`:
  - `get supportsFilterSheet() { return false; }`
  - `getSheetSpec() → { title, searchLabel, defaultLine, sections, reduce, lookups, chips:(state)=>Chip[], normalize:(state)=>state, countText? }`
  - `renderSheetTopArea() → string`: a `<div id="<pid>SheetTop">` holding the saved row, the strip, and the result-count line `#<pid>ResultLine`. Put it at the top of `renderView()`'s browse section.
  - `openFilterSheet()`
  - `refreshSheetTop()`
  - `_activeSaved`: the name of the saved search running now, or `null`.
- Saved row wiring:
  - **Tap.** `savedTapAction` decides. `'run'` → `applyFilterState(entry.state, {run:true})`, `_activeSaved = name`, toast `Showing “name”`. `'off'` → `applyFilterState(spec.normalize({}), {run:true})` with features kept, `_activeSaved = null`, toast `“name” off`.
  - **Long-press, 480ms** (or `contextmenu` / Shift+F10), and the sheet's ⋯ button, opens CL's existing confirm-style menu (`CoreAPI.showConfirm`, or a small `.mobile-sheet` list on phones) with:
    - Run;
    - Update with current filters (`saveSearch` with the same name);
    - Rename (`renameSearch`; an error shows a toast);
    - Duplicate (`duplicateSearch`);
    - Delete (`deleteSearch`, then a toast with Undo calling `restoreSearch`).
  - **"+ Save"** asks for a name. Reusing a name asks to replace it.
  - **Edited** is `_activeSaved && !sameState(entry.state, getFilterState(), spec.normalize)`; the strip shows "· edited" and **Update**.
- **Reset** (in the sheet) and "Clear all" (in the strip) both apply `spec.normalize({})` with features kept. Reset also sets `_activeSaved = null`; Clear all keeps it, and the search then shows as edited.
- **Phone:** for a view with `supportsFilterSheet`, render a floating pill `#<pid>SheetPill` above the bottom bar ("Search <source>" or the query, plus "Filters · N"). Tapping it calls `openFilterSheet()`. In `library-mobile.js`, the Online settings sheet's generic section (the Sort / Tags / Features / Saved chips) is hidden when `ProviderRegistry.activeProviderHasFilterSheet()` is true, and its button opens `openFilterSheet()` instead.
- **Desktop:** the toolbar's Filters button calls `openFilterSheet()` (right-hand panel). The top area sits above the grid.
- Produces in `provider-registry.js`: `activeProviderHasFilterSheet() → boolean`.
- The old Saved dropdown (`renderSavedControl`) stays for views without the sheet.

- [ ] **Step 1: Write the failing tests** with `browse-env.mjs` and a stub subclass. Its `getSheetSpec()` returns a spec with `chips` that gives one neutral chip whenever `state.q` is set.
  - `renderSheetTopArea()` contains `id="stubSheetTop"`, `fs-saved-new` and the default line.
  - After `saveSearch(store,'stub','a',{q:'x'})`, a tap action on `a` (call `view._onSavedTap('a')`) applies `{q:'x'}` and sets `_activeSaved === 'a'`. Tapping again applies `{}` and sets `_activeSaved === null`.
  - With `a` active and the state changed to `{q:'y'}`, `view._isEdited()` is `true`, and `_onSavedTap('a')` re-applies `{q:'x'}`.
  - `activeProviderHasFilterSheet()` follows the active view's `supportsFilterSheet`.
- [ ] **Step 2:** Run `node --test tests/browse-sheet-contract.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement as specified: `_onSavedTap`, `_isEdited` and `_openSavedMenu` on `BrowseView`; the pill and the library-mobile switch.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -m "BrowseView: filter sheet contract, saved row, strip, pill"` (after `git add`).

---

### Task 7: cardex filter model

**Files:**
- Create: `modules/providers/cardex/cardex-filters.js`
- Test: `tests/cardex-filters.test.mjs`

**Interfaces:**
- Produces `CARDEX_DEFAULT_STATE`:

```js
{ q: '', mode: 'fts', fields: ['name','description','character','lorebook'], sort: 'newest',
  tags: [], anyTags: [], notTags: [], authors: [], authorMode: 'any', source: [], notSource: [],
  chubVerified: false, chubRecommended: false, nsfw: 'include', kind: 'both', minTokens: 300, maxTokens: null,
  added: { preset: 'any', from: '', to: '' }, created: { preset: 'any', from: '', to: '' },
  excludeForks: false, hasCover: true, deletedAll: false, deletedSome: false,
  hideOwned: false, hidePossible: false }
```

- Produces the functions:
  - `normalizeCardexState(raw) → { state, dropped: string[] }`. It accepts v1 searches (`normalizeCardexSearch` shape): `minTokens: null` → 300, `author: 'name'` → dropped as `'author'`, because a plain name can't be turned into `source/handle`. An `authors` id without `/` is dropped too. Tags are slugged with `cardexTagSlug`. A tag in more than one place keeps only its first place, in the order inc, groups, exc. The 20-tag and 20-author limits are applied.
  - `cardexParams(state, page, today = new Date()) → string`: keys sorted, as the site's writer does (`encodeValue` from `cardex-api.js`). Rules:
    - `minTokens === 300` sends nothing; any other number sends `min_tokens`.
    - `hasCover: false` sends `has_cover=false`.
    - `mode === 'semantic'` sends `mode=semantic`, never `fields` or `sort`, and the page is capped at 10.
    - Text mode sends `fields` only when 1–3 of the 4 are on.
    - `relevance` with no `q` becomes `newest`.
    - Authors: 1 in any-mode → `author`; 2 or more → `any_author` (commas, `\`-escaped as the site's `jo()`); exclude mode → `not_author`.
    - Chub flags are sent only when `source` is exactly `['chub']`.
    - Date presets become `*_after = today − N days` (day 1, week 7, month 30, year 365), `YYYY-MM-DD` in UTC. Custom sends whichever of from/to is set.
    - `deletedAll` → `deleted_from_source=true`; `deletedSome` → `deleted_from_any_source=true`.
    - `hideOwned` and `hidePossible` are never sent; they are client-side.
  - `cardexChips(state) → Chip[]`: one chip per difference from the defaults, plus `default`-tone chips `"Under 300 tokens hidden (default)"` (patch `{minTokens:0}`, not shown when `kind === 'lorebook'`) and `"No cover hidden (default)"` (patch `{hasCover:false}`).
  - `reduceCardex(state, action) → state`:
    - **Tags:** `tag` actions go through `applyTagOp(state, {inc:'tags', exc:'notTags', groups:'anyTags'}, action)` from Task 3.
    - **Authors:** `toggle` adds or removes, at most 20; `mode` switches between `any` and `exclude` and keeps the list.
    - **Sources:** `mode` changes only the sheet's `srcMode`. `srcMode` is UI state kept outside saved state, under `state._ui`, and stripped by `normalize`. `toggle` moves a value into the list for the current mode, or clears it.
  - `countCardexFilters(state) → number` (real chips).

- [ ] **Step 1: Write the failing tests** (one `test()` each):
  - `cardexParams(CARDEX_DEFAULT_STATE, 1)` === `'sort=newest'`.
  - With `{minTokens:0, hasCover:false}`, the result contains `has_cover=false&min_tokens=0`.
  - Semantic mode with `{q:'elf', mode:'semantic', sort:'name', fields:['name']}` at page 12 is exactly `mode=semantic&page=10&q=elf`.
  - `{source:['chub','janitorai'], chubVerified:true}` has no `chub_verified`. `{source:['chub'], chubVerified:true}` has `chub_verified=true`.
  - The authors cases:
    - `{authors:['chub/a']}` → `author=chub/a`;
    - `{authors:['chub/a','risuai/b']}` → `any_author=chub/a,risuai/b`;
    - `{authors:['chub/a'], authorMode:'exclude'}` → `not_author=chub/a`.
  - `{added:{preset:'week'}}` with today `2026-12-22` → `added_after=2026-12-15`.
  - `reduceCardex` with a `tag` `plus` action on `knight` gives `tags ['knight']`. The group rules themselves are tested in Task 3.
  - Typing `-sapphic` is not this module's job (the alias lookup is in Task 8); here, `minus` on `wlw` → `notTags ['wlw']`.
  - Migration:
    - `normalizeCardexState({q:'x', author:'Bob', anyTags:[['a','b']], minTokens:null})` gives `dropped ['author']`, `anyTags [['a','b']]`, `minTokens 300`;
    - a v1 search with `kind:'both'` and `excludeForks:true` keeps both.
  - `cardexChips(CARDEX_DEFAULT_STATE)` lists exactly the two default chips; `countCardexFilters` of it is 0.
- [ ] **Step 2:** Run `node --test tests/cardex-filters.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement. Reuse `CARDEX_SOURCES`, `CARDEX_SORTS`, `CARDEX_KINDS`, `CARDEX_NSFW` and `cardexTagSlug` from `cardex-api.js`.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -m "cardex: filter model for the sheet"` (after `git add`).

---

### Task 8: cardex lookups and the live count

**Files:**
- Modify: `modules/providers/cardex/cardex-api.js`
- Test: `tests/cardex-lookups.test.mjs`

**Interfaces:**
- Consumes: `cardexParams` (Task 7).
- Produces:
  - `searchCardex(state, page, {signal})`: the existing search, now built from `cardexParams`. It replaces `cardexParams(search, page)`'s v1 builder; `cardexSearchPageUrl(state)` uses the new one too.
  - `fetchCardexTags({q, cursor, signal}) → {tags:[{slug,label,count,matched}], next}`
    - With `q`: `GET /api/v1/tags?q=&limit=50[&cursor=]`; `matched` is `matched_label` when `via_alias`.
    - Without `q`: `GET /api/v1/tags[?page=n]`, 200 a page, where `next` is `page+1` while `page < pages`.
  - `fetchCardexAuthors({q, cursor, signal}) → {authors:[{id:'source/handle', name: display_name, source, count: card_count}], next}`, from `GET /api/v1/search/authors?q=&limit=50[&cursor=]`.
  - `fetchCardexCount(state, {signal}) → {total, capped}`, from `GET /api/v1/search/count?<cardexParams without page>`.
  - `normalizeCardexItem` gains `authorHandle: raw.creator?.handle ?? ''`.

- [ ] **Step 1: Write the failing tests** with a stubbed `globalThis.fetch` that records URLs and returns the shapes captured on 2026-12-22. Assert:
  - the exact request URLs;
  - the mapping: a `via_alias` tag `{slug:'girl', matched_label:'knightgirl'}` → `{slug:'girl', matched:'knightgirl'}`;
  - an author `{source:'chub', handle:'Anonymous', display_name:'Anonymous', card_count:63222}` → `{id:'chub/Anonymous', …, count:63222}`;
  - `fetchCardexCount` returning `{total:15119, capped:false}`;
  - `normalizeCardexItem({slug:'a-1', creator:{name:'n', source:'risuai', handle:'h'}}).authorHandle === 'h'`.
- [ ] **Step 2:** Run `node --test tests/cardex-lookups.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement on top of the existing `cardexFetch` (direct first, CORS-proxy fallback, 429 retries).
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass. Fix `tests/cardex-browse-state.test.mjs` only where it asserted v1 query strings, and note each change in the ledger.
- [ ] **Step 5:** Commit: `git commit -m "cardex: tag, author and count lookups"` (after `git add`).

---

### Task 9: cardex on the sheet

**Files:**
- Create: `modules/providers/cardex/cardex-sheet.js`
- Modify: `modules/providers/cardex/cardex-browse.js`
- Test: `tests/cardex-browse-state.test.mjs` (extend)

**Interfaces:**
- Consumes: Tasks 6, 7 and 8.
- Produces `cardexSheetSpec(view) → spec` for `getSheetSpec()`. Its sections follow the prototype's cardex screen, in order:
  1. Search, Text/Semantic, Search in;
  2. Sort and direction (direction is a button that flips between the `*_desc` / `*_asc` or `newest` / `oldest` pairs);
  3. Tags;
  4. Author;
  5. Sources;
  6. Kind, NSFW, min/max tokens;
  7. Added, Created;
  8. Cards (Hide forks, Only cards with a cover, Deleted from all sources, Deleted from a source);
  9. Character Library (Hide owned, Hide possible);
  10. Saved searches.

  Default line: "Newest added · all cards".
- In `cardex-browse.js`:
  - `get supportsFilterSheet() { return true; }`
  - `cdxSearch` holds the v2 state from `normalizeCardexState`.
  - `searchFromForm` and `writeSearchIntoForm` are removed, along with the `cdxFiltersDropdown` markup and its listeners. The toolbar keeps sort-free buttons: Filters (opens the sheet), Open on cardex, Refresh.
  - `getFilterState()` returns the v2 state.
  - `applyFilterState(raw, {run})` normalizes, returns `dropped`, and runs.
  - `getFeatureKeys()` returns `['hideOwned','hidePossible','excludeForks']`, unchanged.
  - The "Come back to my last search" checkbox moves into the sheet's Character Library group.
  - `rememberLast` stores v2, and `startingSearch` reads v1 or v2 through `normalizeCardexState`.
  - `filterByAuthor(row)` sets `{authors:[`${row.authorSource}/${row.authorHandle}`], authorMode:'any'}` and runs.
- Lookups:
  - the tag picker's rows come from `fetchCardexTags`, debounced 250ms; with an empty box they are the most-used tags. "Load more" follows `next`.
  - The author picker likewise uses `fetchCardexAuthors`.
  - Each lookup and the count use their own token: a reply is ignored if its token isn't the latest.
- Typing `-word` then Enter excludes, and `word` then Enter includes. When the first lookup row for that word is an alias match, its `slug` is used; otherwise the typed slug.
- Saved entries made by v1 load through `normalizeCardexState`. The first time `dropped` is non-empty for an entry, the toast says what was dropped.

- [ ] **Step 1: Write the failing tests** (extend `tests/cardex-browse-state.test.mjs`):
  - `view.supportsFilterSheet === true`.
  - Applying a v1 saved state `{q:'wlw', tags:['omegaverse'], author:'Bob'}` returns `['author']` and sends a request containing `q=wlw` and `tags=omegaverse`.
  - The default state's request contains no `min_tokens`. Applying the `"Under 300 tokens hidden (default)"` chip's patch sends `min_tokens=0`.
  - `getSheetSpec().reduce` with a `tag` `plus` action, followed by a commit, sends `tags=<slug>`.
  - Out-of-order lookups: two `fetchCardexTags` calls resolving in reverse order leave the rows of the second query.
- [ ] **Step 2:** Run `node --test tests/cardex-browse-state.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement as specified.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -m "cardex: search and filters on the sheet"` (after `git add`).

---

### Task 10: Saucepan filter model

**Files:**
- Modify: `modules/providers/saucepan/saucepan-filter-state.js`, `modules/providers/saucepan/saucepan-api.js`
- Test: `tests/saucepan-filter-state.test.mjs` (extend)

**Interfaces:**
- Consumes: the Task 1 results. Any field marked ignored is left out of `saucepanSearchBody`, its section item, and these tests.
- Produces `SAUCEPAN_SORT_OPTIONS`, in this order, `{value,label,orderBy,asc}`:

| value | label | orderBy | asc |
|---|---|---|---|
| trending | Trending | trending | false |
| popular | Most popular | popularity | false |
| unpopular | Least popular | popularity | true |
| new | New | created | false |
| new_unfiltered | New (Unfiltered) | created_unfiltered | false |
| oldest | Oldest first | created | true |
| updated | Recently updated | updated | false |
| least_updated | Least recently updated | updated | true |
| name_asc | Name A–Z | name | true |
| name_desc | Name Z–A | name | false |
| portraits | Most portraits | portrait_count | false |
| lorebooks | Most lorebooks | lorebook_count | false |
| collections | Most collections | group_count | false |
| scenarios | Most scenarios | scenario_count | false |
| random | Random | random | false |

- Produces `SAUCEPAN_DEFAULT_STATE`: the existing keys, plus:
  - `sort: 'new_unfiltered'`
  - `posted: {preset:'any', from:'', to:''}`
  - `contentWarnings: true`
  - `extraSpicy: 'any'` (any | hide | only)
  - `must: {portraits:false, collections:false, lorebooks:false, playbooks:false, music:false, scenarios:false}`
  - `openDefinition: true`
  - `groupChats: 'any'` (any | any_pairing | same_creator | same_collection)
  - `creators: 'all'` (all | following | not_following)
  - `anyTags: []` (Any-of groups; `tags` are the + tags and `excludedTags` the − tags)
  - `matchAllFandoms: false`
- `hideExtreme` and `showLocked` are removed from the state. Old values map: `contentWarnings = !hideExtreme`, `openDefinition = !showLocked`. Legacy sorts map `saucepan_new` → `new`, `saucepan_trending` → `trending`, `saucepan_popular` → `popular`.
- `SAUCEPAN_FEATURE_KEYS = ['hideOwned','hidePossible','openDefinition','customProvidersOnly']`. A stored `showLocked` feature maps on read.
- Produces `saucepanSearchBody(state, {limit, offset, persistentExclude = [], cwTags = SAUCEPAN_CW_EXTREME_TAGS, today = new Date()}) → body`. Rules:
  - `text_search` is the query or `null`.
  - `cnf_tags`: `[...tags.map(t => [t]), ...anyTags]`. Omitted when both are empty.
  - `excluded_tags`: `excludedTags` ∪ `persistentExclude` ∪ (`contentWarnings ? [] : cwTags`).
  - `fandom_tags`, `excluded_fandom_tags`, and `match_all_fandom_tags: matchAllFandoms`.
  - `sus: nsfw`.
  - `extra_spicy`: any → null, only → true, hide → false.
  - `order_by` and `asc` from the sort table.
  - `min_portrait_count: 1`, `min_group_count: 1`, `min_lorebook_count: 1`, `min_scenario_count: 2`, `has_playbook: true`, `has_music: true`: each only when on.
  - `group_chat_filter` only when not `any`; `creator_follow_filter` only when not `all`.
  - `posted_at_from` / `posted_at_to`: presets day / week / 2 weeks / month / 3 months / 6 months / year = 1 / 7 / 14 / 30 / 90 / 180 / 365 days, `YYYY-MM-DD`.
  - `open_definition_only: openDefinition`; `hide_hidden_content: false`.
- `saucepanChips(state) → Chip[]` and `reduceSaucepan(state, action) → state`:
  - `tag` actions go through `applyTagOp(state, {inc:'tags', exc:'excludedTags', groups:'anyTags'}, action)` (Task 3);
  - fandom rows cycle include → exclude → off;
  - the fandoms' "Match all included" switch.
- `searchSaucepan(opts)` in `saucepan-api.js` takes `{body}`, built by `saucepanSearchBody`, and posts it as is. Its other options stay for callers that pass none.

- [ ] **Step 1: Write the failing tests:**
  - `saucepanSearchBody(SAUCEPAN_DEFAULT_STATE, {limit:24, offset:0})` has `order_by 'created_unfiltered'`, `open_definition_only true`, `extra_spicy null`, no `cnf_tags`, and no `group_chat_filter` or `min_portrait_count` keys.
  - `{tags:['a'], anyTags:[['b','c']]}` → `cnf_tags [['a'],['b','c']]`.
  - `{contentWarnings:false}` → `excluded_tags` contains every `SAUCEPAN_CW_EXTREME_TAGS` entry. (Task 1 may have replaced that list with `SAUCEPAN_CW_TAGS`; use whichever `saucepan-api.js` exports.)
  - `{must:{portraits:true, scenarios:true}}` → `min_portrait_count 1`, `min_scenario_count 2`.
  - `{posted:{preset:'2w'}}` with today `2026-12-22` → `posted_at_from '2026-12-08'`.
  - Migration: `normalizeSaucepanState({sort:'saucepan_trending', hideExtreme:true, showLocked:true})` gives `sort 'trending'`, `contentWarnings false`, `openDefinition false`, `dropped []`.
- [ ] **Step 2:** Run `node --test tests/saucepan-filter-state.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass. Update `saucepan-browse-state.test.mjs` assertions only where they named old keys, and ledger each change.
- [ ] **Step 5:** Commit: `git commit -m "Saucepan: full filter model and search body"` (after `git add`).

---

### Task 11: Saucepan on the sheet

**Files:**
- Create: `modules/providers/saucepan/saucepan-sheet.js`
- Modify: `modules/providers/saucepan/saucepan-browse.js`
- Test: `tests/saucepan-browse-state.test.mjs` (extend)

**Interfaces:**
- Consumes: Tasks 1, 6 and 10.
- Produces `saucepanSheetSpec(view)`. Its sections follow the prototype's Saucepan screen, in order:
  1. Search;
  2. Sort, with the two-News help line;
  3. Posted;
  4. Content (Content warnings, Spicy, Extra spicy);
  5. Must have;
  6. Group chats and Creators. Creators is left out of `sections` while `saucepanMe` has no user, and `reduceSaucepan` resets `creators` to `'all'` then;
  7. Tags: the shared `tagPicker`. Rows come from `SAUCEPAN_TAG_LIST` (Task 1) ∪ `saucepanDiscoveredTags`, filtered by the typed text, 8 at a time, with "Load more". There are no counts.
     Fandoms: a `triList` from `fetchSaucepanFandoms()` with the "Match all included" switch;
  8. Character Library (Hide owned, Hide possible, Custom providers allowed);
  9. Saved searches.

  Default line: "New (Unfiltered) · open definitions".
- In `saucepan-browse.js`:
  - `get supportsFilterSheet() { return true; }`
  - The module state holds one `saucepanState` object instead of the separate `saucepanSortMode` … `saucepanCustomProvidersOnly` variables.
  - `getSaucepanFilterState` and `applySaucepanFilterState` read and write it.
  - `loadCharacters` calls `searchSaucepan({body: saucepanSearchBody(saucepanState, {limit: PAGE_SIZE, offset, persistentExclude: getProviderExcludeTags('saucepan') || []})})`.
  - The Tags, Fandoms and Features dropdowns and the NSFW toggle button are removed from `renderFilterBar`; the toolbar keeps Filters (opens the sheet) and Refresh.
  - The `saucepanNsfw` and `saucepanHideExtreme` settings stay the stored home of Spicy and Content warnings (`contentWarnings = !getSetting('saucepanHideExtreme')`).
  - `applyDefaults` maps a legacy default sort through the Task 10 table.
  - The creator-browsing banner (`saucepanCreatorBanner`) and the custom-providers policy note are unchanged.

- [ ] **Step 1: Write the failing tests:**
  - `view.supportsFilterSheet === true`.
  - With a stubbed `_apiRequest` recording bodies: applying `{sort:'name_asc', must:{music:true}}` with `{run:true}` posts `order_by 'name'`, `asc true`, `has_music true`.
  - With `saucepanMe` unset, `getSheetSpec().sections` contains no Creators item, and applying `{creators:'following'}` posts no `creator_follow_filter`.
  - The sticky features still round-trip: `openDefinition:false` saved in features is applied before the first load.
- [ ] **Step 2:** Run `node --test tests/saucepan-browse-state.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement as specified.
- [ ] **Step 4:** Run `node --test tests/*.test.mjs`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -m "Saucepan: search and filters on the sheet"` (after `git add`).

---

### Task 12: Phone and desktop check, version, ship

**Files:**
- Modify: `manifest.json` (`"version": "7.3.0"`)
- Create: `/home/claude/e2e/sheet.mjs` (local harness only, not committed to CL)

- [ ] **Step 1:** Start the test SillyTavern (`/tmp/sttest`, port 8123) with this branch's CL copied in, as `e2e.mjs` does.
- [ ] **Step 2:** Write `sheet.mjs`. At 390×844 with `html.cl-mobile`, for each of cardex and Saucepan:
  - open the sheet from the pill;
  - close it by ✕, by backdrop, by a drag of 150px on the handle, by Show results, and by `history.back()`. After each close, assert that the overlay is hidden and that a changed filter ran a new search (count the requests);
  - cardex only:
    - build "Any of knight or elf";
    - exclude a source;
    - remove the "(default)" token chip and assert the request has `min_tokens=0`;
  - saved searches:
    - save one, then tap it off, then on again;
    - edit it and check "· edited", then Update;
    - long-press, then Rename and Delete with Undo.

  Take screenshots `u5-cardex-sheet.png` and `u6-saucepan-sheet.png`. Then repeat the open and close at 1280×800 to check the side panel.
  Expected: every assertion passes. Read both screenshots.
- [ ] **Step 3:** Saucepan live run. Saucepan needs the user's session, which the test SillyTavern doesn't have, so this is checked on the user's phone after install. List the checks for the user in the final message.
- [ ] **Step 4:** Bump `manifest.json` to `7.3.0`. Run `node --test tests/*.test.mjs` and `(cd extras/cl-helper && node --test test/*.mjs)`. Expected: all pass, and cl-helper is unchanged at 1.13.1.
- [ ] **Step 5:** Commit: `git commit -am "Character Library 7.3.0: search and filter sheet"`. Then use superpowers:finishing-a-development-branch.
